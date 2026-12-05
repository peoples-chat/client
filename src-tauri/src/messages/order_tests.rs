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

/// No message in the group yet.
const NONE: u64 = 0;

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

    order.admitted("ab", NONE, || send("first")).await;
    tokio::time::advance(Duration::from_millis(10)).await;
    order.admitted("ab", NONE, || send("second")).await;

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
    order.admitted("ab", NONE, || async {}).await;
    tokio::time::advance(Duration::from_millis(200)).await;
    let before = now_of(&order);
    order.admitted("ab", NONE, || async {}).await;
    assert_eq!(now_of(&order), before);
}

#[tokio::test(start_paused = true)]
async fn other_groups_do_not_wait() {
    let order = clock_from(Duration::from_millis(1_000_000_100));
    order.admitted("ab", NONE, || async {}).await;
    let before = now_of(&order);
    order.admitted("cd", NONE, || async {}).await;
    assert_eq!(now_of(&order), before, "another group");
    // A group id in other letters is the same group.
    order.admitted("AB", NONE, || async {}).await;
    assert_eq!(now_of(&order).as_secs(), 1_000_001);
}

#[tokio::test(start_paused = true)]
async fn the_second_counts_from_when_mdk_answered() {
    // MDK took long to admit the first, and its second is the one it answered in.
    let order = clock_from(Duration::from_millis(1_000_000_100));
    order
        .admitted("ab", NONE, || {
            tokio::time::sleep(Duration::from_millis(1_000))
        })
        .await;
    assert_eq!(now_of(&order).as_secs(), 1_000_001);
    let second = order
        .admitted("ab", NONE, || async { order.second() })
        .await;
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
                    .admitted("ab", NONE, || async {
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
                .started("ab", NONE, || tokio::time::sleep(Duration::from_secs(30)))
                .await;
        })
    };
    tokio::task::yield_now().await;
    let second = order
        .admitted("ab", NONE, || async { order.second() })
        .await;
    assert_eq!(second, 1_000_001, "not after the 30 seconds of the first");
    assert!(!published.is_finished());
    published.await.unwrap();
}

// #1037: Alice's message came in at 1_000_000 and Bob answered in the same second. MDK ordered the two by event id, so his
// answer was above her message half of the time, and his chat list showed her message as the last one.

#[tokio::test(start_paused = true)]
async fn an_answer_to_a_message_of_this_second_waits_for_the_next_one() {
    let order = clock_from(Duration::from_millis(1_000_000_400));
    let second = order
        .admitted("ab", 1_000_000, || async { order.second() })
        .await;
    assert_eq!(second, 1_000_001);
    assert_eq!(
        now_of(&order),
        Duration::from_secs(1_000_001),
        "and no longer"
    );
}

#[tokio::test(start_paused = true)]
async fn a_send_that_starts_after_a_message_of_this_second_waits_too() {
    let order = clock_from(Duration::from_millis(1_000_000_400));
    let second = order
        .started("ab", 1_000_000, || async { order.second() })
        .await;
    assert_eq!(second, 1_000_001);
}

#[tokio::test(start_paused = true)]
async fn a_message_of_an_earlier_second_holds_nothing_back() {
    let order = clock_from(Duration::from_millis(1_000_000_400));
    let before = now_of(&order);
    order.admitted("ab", 999_999, || async {}).await;
    assert_eq!(now_of(&order), before);
}

#[tokio::test(start_paused = true)]
async fn a_message_from_a_clock_that_is_ahead_is_not_waited_for() {
    // Its sender's clock is an hour ahead of this one.
    let order = clock_from(Duration::from_millis(1_000_000_400));
    let before = now_of(&order);
    order.admitted("ab", 1_003_600, || async {}).await;
    assert_eq!(now_of(&order), before);
    // The order of this device's own sends still holds.
    let second = order
        .admitted("ab", 1_003_600, || async { order.second() })
        .await;
    assert_eq!(second, 1_000_001);
}
