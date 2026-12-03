// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/Shared/PinnedHTTPSFetcher.swift, PinnedHTTPSFetchLifetime.swift and
// HostResolutionGuard.swift
//! Fetches from addresses other people chose. A host name is resolved once, every answer has to be public, and the
//! connection goes to an address that was checked. TLS still authenticates the name, so DNS cannot answer differently
//! between the check and the connection.

use std::{
    future::Future,
    net::{IpAddr, SocketAddr, ToSocketAddrs},
    pin::Pin,
    sync::Arc,
    time::Duration,
};

use tokio::{
    sync::Semaphore,
    time::{Instant, timeout_at},
};
use url::{Host, Url};

use super::address::{image_url, is_non_public_host, is_non_public_resolved};
use crate::ipc::redact;

/// A lookup blocks a thread for as long as the system's resolver likes, so there are few, and no queue.
const MAX_DNS_LOOKUPS: usize = 6;
const MAX_REDIRECTS: usize = 5;
/// For all of a fetch: lookups, redirects and addresses tried.
const TOTAL_BUDGET: Duration = Duration::from_secs(60);

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct FetchRequest {
    pub url: Url,
    pub accept: &'static str,
    /// For one address.
    pub timeout: Duration,
    pub max_bytes: usize,
    /// What a successful answer has to say it is (`image/gif`), in lower case. Empty: anything.
    pub media_types: &'static [&'static str],
}
redact!(FetchRequest);

/// Where to connect, and the name TLS has to authenticate.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Endpoint {
    pub address: IpAddr,
    pub tls_server_name: String,
}
redact!(Endpoint);

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct FetchResponse {
    pub status: u16,
    pub location: Option<String>,
    /// The type the answer says it is, without its parameters, in lower case.
    pub media_type: Option<String>,
    pub body: Vec<u8>,
}
redact!(FetchResponse);

/// Names no address.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FetchError {
    InvalidRequest,
    /// The status of an answer that was neither a success nor a redirect.
    HttpStatus(u16),
    /// A success of a type the request does not take.
    UnsupportedMediaType,
    ResolutionFailed,
    ResolvesToPrivateAddress,
    TooManyLookups,
    UnsafeRedirect,
    TooManyRedirects,
    TooLarge,
    TimedOut,
    Failed,
}

pub(crate) type Pending<T> = Pin<Box<dyn Future<Output = Result<T, FetchError>> + Send>>;
pub(crate) type Resolver = Arc<dyn Fn(&str) -> Vec<IpAddr> + Send + Sync>;
pub(crate) type Attempt =
    Arc<dyn Fn(FetchRequest, Endpoint, Duration) -> Pending<FetchResponse> + Send + Sync>;

/// What fetches: the real thing, or a test's answers.
pub(crate) type Transport = Arc<dyn Fn(FetchRequest) -> Pending<Vec<u8>> + Send + Sync>;

/// A page and the address its redirects ended at, which its relative addresses are read against.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct FetchedPage {
    pub url: Url,
    pub body: Vec<u8>,
}
redact!(FetchedPage);

/// The same fetch for a page: the real thing, or a test's answers.
pub(crate) type PageTransport = Arc<dyn Fn(FetchRequest) -> Pending<FetchedPage> + Send + Sync>;

/// One set of places for the lookups of the whole app, as White Noise's `PinnedHTTPSFetcher.dnsSlots`.
fn shared_lookups() -> Arc<Semaphore> {
    static LOOKUPS: std::sync::OnceLock<Arc<Semaphore>> = std::sync::OnceLock::new();
    LOOKUPS
        .get_or_init(|| Arc::new(Semaphore::new(MAX_DNS_LOOKUPS)))
        .clone()
}

#[derive(Clone)]
pub(crate) struct PinnedFetcher {
    resolver: Resolver,
    attempt: Attempt,
    lookups: Arc<Semaphore>,
}

impl PinnedFetcher {
    fn new() -> Self {
        Self {
            resolver: Arc::new(system_resolver),
            attempt: Arc::new(|request, endpoint, timeout| {
                Box::pin(get(request, endpoint, timeout))
            }),
            lookups: shared_lookups(),
        }
    }

    #[cfg(test)]
    pub(crate) fn with(resolver: Resolver, attempt: Attempt, lookups: usize) -> Self {
        Self {
            resolver,
            attempt,
            lookups: Arc::new(Semaphore::new(lookups)),
        }
    }

    pub(crate) fn transport() -> Transport {
        let fetcher = Self::new();
        Arc::new(move |request| {
            let fetcher = fetcher.clone();
            Box::pin(async move { fetcher.fetch(request).await })
        })
    }

    pub(crate) fn page_transport() -> PageTransport {
        Self::new().pages()
    }

    /// This fetcher, for pages.
    pub(crate) fn pages(self) -> PageTransport {
        Arc::new(move |request| {
            let fetcher = self.clone();
            Box::pin(async move { fetcher.fetch_page(request).await })
        })
    }

    /// The body of a successful answer.
    async fn fetch(&self, request: FetchRequest) -> Result<Vec<u8>, FetchError> {
        self.fetch_page(request).await.map(|page| page.body)
    }

    /// The body of a successful answer, and where the redirects ended.
    async fn fetch_page(&self, mut request: FetchRequest) -> Result<FetchedPage, FetchError> {
        let deadline = Instant::now() + TOTAL_BUDGET;
        for redirects in 0..=MAX_REDIRECTS {
            let response = self.fetch_once(&request, deadline).await?;
            check(deadline)?;
            match response.status {
                200..=299 => {
                    let url = request.url.clone();
                    return accepted(&request, response).map(|body| FetchedPage { url, body });
                }
                300..=399 => {}
                status => return Err(FetchError::HttpStatus(status)),
            }
            if redirects < MAX_REDIRECTS {
                request.url = redirected(&request.url, response.location.as_deref())?;
            }
        }
        Err(FetchError::TooManyRedirects)
    }

    async fn fetch_once(
        &self,
        request: &FetchRequest,
        deadline: Instant,
    ) -> Result<FetchResponse, FetchError> {
        if image_url(request.url.as_str()).is_none() {
            return Err(FetchError::InvalidRequest);
        }
        let endpoints = self.resolve(request.url.clone(), deadline).await?;
        let mut last = FetchError::Failed;
        for endpoint in endpoints {
            check(deadline)?;
            let timeout = request
                .timeout
                .min(deadline.saturating_duration_since(Instant::now()));
            let attempt = (self.attempt)(request.clone(), endpoint, timeout);
            match tokio::time::timeout(timeout, attempt).await {
                Ok(Ok(response)) => return Ok(response),
                Ok(Err(error)) => last = error,
                Err(_) => last = FetchError::TimedOut,
            }
        }
        check(deadline)?;
        Err(last)
    }

    /// The thread keeps its place until it is done, also when nobody waits for it any more.
    async fn resolve(&self, url: Url, deadline: Instant) -> Result<Vec<Endpoint>, FetchError> {
        check(deadline)?;
        let place = self
            .lookups
            .clone()
            .try_acquire_owned()
            .map_err(|_| FetchError::TooManyLookups)?;
        let resolver = self.resolver.clone();
        let lookup = tokio::task::spawn_blocking(move || {
            let endpoints = endpoints(&url, &*resolver);
            drop(place);
            endpoints
        });
        timeout_at(deadline, lookup)
            .await
            .map_err(|_| FetchError::TimedOut)?
            .map_err(|_| FetchError::Failed)?
    }
}

/// The body, when it is of a type the request takes.
fn accepted(request: &FetchRequest, response: FetchResponse) -> Result<Vec<u8>, FetchError> {
    let takes = |media_type: &String| request.media_types.contains(&media_type.as_str());
    if request.media_types.is_empty() || response.media_type.as_ref().is_some_and(takes) {
        Ok(response.body)
    } else {
        Err(FetchError::UnsupportedMediaType)
    }
}

fn check(deadline: Instant) -> Result<(), FetchError> {
    if Instant::now() < deadline {
        Ok(())
    } else {
        Err(FetchError::TimedOut)
    }
}

/// The addresses of the host, when every one is public.
fn endpoints(
    url: &Url,
    resolver: &dyn Fn(&str) -> Vec<IpAddr>,
) -> Result<Vec<Endpoint>, FetchError> {
    let host = url.host().ok_or(FetchError::InvalidRequest)?;
    let name = url.host_str().unwrap_or_default().to_owned();
    if url.scheme() != "https" || url.port().is_some() || is_non_public_host(&name) {
        return Err(FetchError::InvalidRequest);
    }
    let addresses = match host {
        Host::Ipv4(address) => vec![IpAddr::V4(address)],
        Host::Ipv6(address) => vec![IpAddr::V6(address)],
        Host::Domain(domain) => resolver(domain),
    };
    if addresses.is_empty() {
        return Err(FetchError::ResolutionFailed);
    }
    if addresses.iter().copied().any(is_non_public_resolved) {
        return Err(FetchError::ResolvesToPrivateAddress);
    }
    let endpoint = |address| Endpoint {
        address,
        tls_server_name: name.clone(),
    };
    Ok(addresses.into_iter().map(endpoint).collect())
}

fn system_resolver(host: &str) -> Vec<IpAddr> {
    let Ok(addresses) = (host, 443).to_socket_addrs() else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for address in addresses.map(|address| address.ip()) {
        if !found.contains(&address) {
            found.push(address);
        }
    }
    found
}

fn redirected(current: &Url, location: Option<&str>) -> Result<Url, FetchError> {
    location
        .and_then(|location| current.join(location).ok())
        .and_then(|url| image_url(url.as_str()))
        .ok_or(FetchError::UnsafeRedirect)
}

/// One request to one address that was checked. Follows no redirect and uses no proxy.
async fn get(
    request: FetchRequest,
    endpoint: Endpoint,
    timeout: Duration,
) -> Result<FetchResponse, FetchError> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .http1_only()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .pool_max_idle_per_host(0)
        .timeout(timeout)
        // The port is the URL's.
        .resolve(
            &endpoint.tls_server_name,
            SocketAddr::new(endpoint.address, 0),
        )
        .build()
        .map_err(|_| FetchError::Failed)?;
    let url = request.url.clone();
    exchange(&client, url, &request).await
}

/// The request and what is read of the answer. No cookie goes with it: the client keeps none.
pub(crate) async fn exchange(
    client: &reqwest::Client,
    url: Url,
    request: &FetchRequest,
) -> Result<FetchResponse, FetchError> {
    let mut response = client
        .get(url)
        .header(reqwest::header::ACCEPT, request.accept)
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .header(reqwest::header::CACHE_CONTROL, "no-store")
        .send()
        .await
        .map_err(failure)?;
    let status = response.status().as_u16();
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let media_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(|essence| essence.trim().to_ascii_lowercase());
    let mut body = Vec::new();
    // Nobody reads what comes with a redirect or an error.
    if response.status().is_success() {
        if response
            .content_length()
            .is_some_and(|length| length > request.max_bytes as u64)
        {
            return Err(FetchError::TooLarge);
        }
        while let Some(chunk) = response.chunk().await.map_err(failure)? {
            if chunk.len() > request.max_bytes - body.len() {
                return Err(FetchError::TooLarge);
            }
            body.extend_from_slice(&chunk);
        }
    }
    Ok(FetchResponse {
        status,
        location,
        media_type,
        body,
    })
}

fn failure(error: reqwest::Error) -> FetchError {
    if error.is_timeout() {
        FetchError::TimedOut
    } else {
        FetchError::Failed
    }
}

#[cfg(test)]
#[path = "fetch_tests.rs"]
mod tests;
