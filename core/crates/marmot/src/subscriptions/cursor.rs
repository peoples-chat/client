// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/ProjectionSequenceCursor.swift
//! Which replacement of a window is the latest one shown.

/// Where a complete replacement stands: the native handle it came from, and its place in that handle's order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Revision {
    pub generation: String,
    pub sequence: u64,
}

/// A generation is installed only when attaching a new native handle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectionSequenceCursor {
    generation: String,
    sequence: u64,
}

impl ProjectionSequenceCursor {
    pub fn new(revision: Revision) -> Self {
        Self {
            generation: revision.generation,
            sequence: revision.sequence,
        }
    }

    pub fn is_same_generation(&self, revision: &Revision) -> bool {
        self.generation == revision.generation
    }

    /// Moves to `revision` when it is newer, in the same generation. Gaps are legal: MDK coalesces for slow receivers.
    pub fn accept(&mut self, revision: &Revision) -> bool {
        if !self.is_same_generation(revision) || revision.sequence <= self.sequence {
            return false;
        }
        self.sequence = revision.sequence;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn revision(generation: &str, sequence: u64) -> Revision {
        Revision {
            generation: generation.to_owned(),
            sequence,
        }
    }

    #[test]
    fn only_a_newer_sequence_of_the_same_generation_is_accepted() {
        let mut cursor = ProjectionSequenceCursor::new(revision("a", 4));
        assert!(!cursor.accept(&revision("a", 4)), "equal");
        assert!(!cursor.accept(&revision("a", 3)), "older");
        assert!(cursor.accept(&revision("a", 5)));
        assert!(cursor.accept(&revision("a", 9)), "a gap");
        assert!(!cursor.accept(&revision("a", 8)), "late");
    }

    #[test]
    fn another_generation_is_refused_and_changes_nothing() {
        let mut cursor = ProjectionSequenceCursor::new(revision("a", 4));
        assert!(!cursor.accept(&revision("b", 100)));
        assert!(!cursor.is_same_generation(&revision("b", 100)));
        assert!(cursor.accept(&revision("a", 5)));
    }

    #[test]
    fn sequences_beyond_what_javascript_can_count_are_compared_exactly() {
        let mut cursor = ProjectionSequenceCursor::new(revision("a", u64::MAX - 1));
        assert!(cursor.accept(&revision("a", u64::MAX)));
        assert!(!cursor.accept(&revision("a", u64::MAX)));
    }
}
