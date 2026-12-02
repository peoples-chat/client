// SPDX-License-Identifier: AGPL-3.0-only
// Tests of order.rs.

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use tokio::time::Instant;

use super::SendOrder;

/// A clock that is `at` when the test starts and goes on with tokio's, which the tests stop and move by hand.
fn clock_from(at: Duration) -> SendOrder {
    let start = Instant::now();
    SendOrder::with_clock(Arc::new(move || at + start.elapsed()))
}

fn now_of(order: &SendOrder) -> Duration {
    (order.clock)()
}

#[tokio::test(start_paused = true)]
async fn two_messages_of_one_second_get_two_seconds_in_the_order_they_were_sent() {
    // Early in a second: both would have been in it.
    let order = clock_from(Duration::from_millis(1_000_000_100));
    let seconds = Mutex::new(Vec::new());
    let (order_ref, seconds_ref) = (&order, &seconds);
    let send = |text: &'static str| async move {
        let second = order_ref.second();
        seconds_ref.lock().unwrap().push((text, second));
    };

    order.admitted("ab", || send("first")).await;
    tokio::time::advance(Duration::from_millis(10)).await;
    order.admitted("ab", || send("second")).await;

    assert_eq!(
        *seconds.lock().unwrap(),
        [("first", 1_000_000), ("second", 1_000_001)]
    );
    // It waited for the next second, and no longer.
    assert_eq!(now_of(&order), Duration::from_secs(1_000_001));
}

#[tokio::test(start_paused = true)]
async fn a_send_in_a_later_second_does_not_wait() {
    let order = clock_from(Duration::from_millis(1_000_000_900));
    order.admitted("ab", || async {}).await;
    tokio::time::advance(Duration::from_millis(200)).await;
    let before = now_of(&order);
    order.admitted("ab", || async {}).await;
    assert_eq!(now_of(&order), before);
}

#[tokio::test(start_paused = true)]
async fn other_groups_do_not_wait() {
    let order = clock_from(Duration::from_millis(1_000_000_100));
    order.admitted("ab", || async {}).await;
    let before = now_of(&order);
    order.admitted("cd", || async {}).await;
    assert_eq!(now_of(&order), before, "another group");
    // A group id in other letters is the same group.
    order.admitted("AB", || async {}).await;
    assert_eq!(now_of(&order).as_secs(), 1_000_001);
}

#[tokio::test(start_paused = true)]
async fn the_second_counts_from_when_mdk_answered() {
    // MDK took long to admit the first, and its second is the one it answered in.
    let order = clock_from(Duration::from_millis(1_000_000_100));
    order
        .admitted("ab", || tokio::time::sleep(Duration::from_millis(1_000)))
        .await;
    assert_eq!(now_of(&order).as_secs(), 1_000_001);
    let second = order.admitted("ab", || async { order.second() }).await;
    assert_eq!(second, 1_000_002);
}

#[tokio::test(start_paused = true)]
async fn sends_at_once_are_admitted_one_by_one_in_the_order_they_came() {
    let order = Arc::new(clock_from(Duration::from_millis(1_000_000_100)));
    let seconds = Arc::new(Mutex::new(Vec::new()));
    let tasks: Vec<_> = (0..3)
        .map(|number| {
            let order = order.clone();
            let seconds = seconds.clone();
            tokio::spawn(async move {
                order
                    .admitted("ab", || async {
                        seconds.lock().unwrap().push((number, order.second()));
                    })
                    .await;
            })
        })
        .collect();
    for task in tasks {
        task.await.unwrap();
    }
    assert_eq!(
        *seconds.lock().unwrap(),
        [(0, 1_000_000), (1, 1_000_001), (2, 1_000_002)]
    );
}

#[tokio::test(start_paused = true)]
async fn a_long_send_holds_back_only_its_second() {
    let order = Arc::new(clock_from(Duration::from_millis(1_000_000_100)));
    let published = {
        let order = order.clone();
        tokio::spawn(async move {
            order
                .started("ab", || tokio::time::sleep(Duration::from_secs(30)))
                .await;
        })
    };
    tokio::task::yield_now().await;
    let second = order.admitted("ab", || async { order.second() }).await;
    assert_eq!(second, 1_000_001, "not after the 30 seconds of the first");
    assert!(!published.is_finished());
    published.await.unwrap();
}
