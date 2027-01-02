// SPDX-License-Identifier: AGPL-3.0-only

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use super::*;
use crate::accounts::UserProfile;

fn person(id: &str, name: Option<&str>) -> PersonProfile {
    PersonProfile {
        account_id_hex: id.to_owned(),
        npub: format!("npub-{id}"),
        display_name: name.map(str::to_owned),
        pseudonym: "Quiet Heron".to_owned(),
        profile: name.map(|name| UserProfile {
            name: Some(name.to_owned()),
            ..UserProfile::default()
        }),
        picture_url: None,
        website: None,
        address: None,
        about: None,
    }
}

/// The relays: who has a profile there, and who was asked for, in order.
fn relays(known: &[(&str, &str)]) -> (Fetch, Arc<Mutex<Vec<String>>>) {
    let known: Vec<(String, String)> = known
        .iter()
        .map(|(id, name)| ((*id).to_owned(), (*name).to_owned()))
        .collect();
    let asked = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&asked);
    let fetch: Fetch = Arc::new(move |id: String| {
        log.lock().expect("log").push(id.clone());
        let found = known.iter().find(|(known, _)| *known == id);
        let answer = match found {
            Some((_, name)) => Some(person(&id, Some(name))),
            None if id == "failing" => None,
            None => Some(person(&id, None)),
        };
        Box::pin(async move { answer })
    });
    (fetch, asked)
}

async fn next(source: &mut Followed) -> Option<Vec<PersonProfile>> {
    match tokio::time::timeout(Duration::from_millis(200), source.recv()).await {
        Ok(Received::Item(people)) => Some(people),
        Ok(_) => panic!("it ended"),
        Err(_) => None,
    }
}

fn names(people: &[PersonProfile]) -> Vec<Option<&str>> {
    people
        .iter()
        .map(|person| person.display_name.as_deref())
        .collect()
}

#[tokio::test]
async fn a_list_asks_the_relays_for_those_it_has_no_name_for_one_after_the_other() {
    let (fetch, asked) = relays(&[("bb", "Bo"), ("dd", "Dan")]);
    let people = vec![
        person("aa", Some("Astrid")),
        person("bb", None),
        person("cc", None),
        person("dd", None),
    ];
    let mut source = Followed::new(people, Asked::Unknown, fetch);
    let first = next(&mut source).await.expect("Bo");
    assert_eq!(names(&first), [Some("Astrid"), Some("Bo"), None, None]);
    // Nobody has a profile of cc: nothing changed, so nothing is told.
    let second = next(&mut source).await.expect("Dan");
    assert_eq!(
        names(&second),
        [Some("Astrid"), Some("Bo"), None, Some("Dan")]
    );
    assert_eq!(next(&mut source).await, None, "all were asked for");
    assert_eq!(*asked.lock().expect("log"), ["bb", "cc", "dd"]);
}

#[tokio::test]
async fn a_profiles_screen_asks_for_the_latest_and_a_fetch_that_fails_changes_nothing() {
    let (fetch, asked) = relays(&[("aa", "Astrid Nilsen")]);
    let mut source = Followed::new(vec![person("aa", Some("Astrid"))], Asked::Everybody, fetch);
    let latest = next(&mut source).await.expect("the latest");
    assert_eq!(names(&latest), [Some("Astrid Nilsen")]);

    let (fetch, _) = relays(&[]);
    let mut failing = Followed::new(
        vec![person("failing", Some("Kept"))],
        Asked::Everybody,
        fetch,
    );
    assert_eq!(next(&mut failing).await, None);
    assert_eq!(names(failing.people()), [Some("Kept")]);
    assert_eq!(*asked.lock().expect("log"), ["aa"]);
}

#[tokio::test]
async fn each_person_is_in_it_once_in_their_order() {
    let (fetch, asked) = relays(&[]);
    let people = vec![person("aa", None), person("bb", None), person("AA", None)];
    let mut source = Followed::new(people, Asked::Unknown, fetch);
    assert_eq!(source.people().len(), 2);
    assert_eq!(next(&mut source).await, None);
    assert_eq!(*asked.lock().expect("log"), ["aa", "bb"]);
}
