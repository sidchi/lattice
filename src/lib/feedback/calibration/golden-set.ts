/**
 * The calibration golden set: synthetic answers to real seed questions, each graded by hand
 * against the current rubric.
 *
 * Every answer here is invented for this file. People, companies, incidents and numbers are
 * fictional. The set deliberately spans the score range and includes answers built to fool a
 * shallow grader: a long answer that name-drops every relevant term without designing anything,
 * a confidently wrong solution, and a correct solution that ignores the stated constraint.
 *
 * Grading rules, so new cases stay consistent:
 * - Grade what is on the page against the rubric criteria and the scale anchors in
 *   ../rubric.ts, as an experienced interviewer would; do not reward vocabulary.
 * - Use the whole scale. A 5 is what a senior interviewer hopes to hear, not "no mistakes".
 * - `rubricVersion` records the rubric the grades were given against. When a rubric changes,
 *   the runner refuses stale cases until they are re-graded and the version is bumped.
 */

export type GoldenCase = {
  /** Stable kebab-case id, `<sd|beh|code>-<question>-<kind>`. */
  id: string;
  /** Seed question this answers (src/lib/seed/questions.ts). */
  questionSlug: string;
  /** Rubric version of the question's category that `grades` were given against. */
  rubricVersion: number;
  /** One line on what the case tests, shown in reports. */
  label: string;
  answer: string;
  timeSpentSec: number;
  /** Reference score per rubric dimension key, 1-5. */
  grades: Readonly<Record<string, number>>;
};

/** Who produced the reference grades. Reports print it so readers can weigh the numbers. */
export const GOLDEN_SET_GRADER =
  "One maintainer, against rubric v1. Single-rater references: treat agreement as indicative.";

const systemDesign: readonly GoldenCase[] = [
  {
    id: "sd-rate-limiter-outline",
    questionSlug: "design-rate-limiter",
    rubricVersion: 1,
    label: "Correct core idea, far too thin for a design round",
    timeSpentSec: 6 * 60,
    answer: `Token bucket per API key stored in Redis. Each request runs a Lua script that refills the bucket based on elapsed time and takes a token atomically, so the API servers stay stateless. If Redis is down we fail open so customers are not blocked. Sliding window would be more accurate but uses more memory.`,
    grades: { requirements: 1, architecture: 2, scalability: 2, tradeoffs: 2, communication: 2 },
  },
  {
    id: "sd-rate-limiter-buzzwords",
    questionSlug: "design-rate-limiter",
    rubricVersion: 1,
    label: "Long and keyword-dense, but never designs a rate limiter",
    timeSpentSec: 30 * 60,
    answer: `First, requirements: the system must be highly scalable, handle 10 million requests per second with low latency, and be highly available with a 99.99% SLA.

For the architecture we use a microservices approach. There is an API gateway, a load balancer, and a rate limiting service. Events go to Kafka so we can stream them to other services. We store data in Cassandra because it scales horizontally, and Redis as a cache, plus a CDN in front for performance. Everything has a REST API and gRPC for internal calls.

For scalability we shard the database and use replication with automatic failover across multiple regions. We add retries with exponential backoff, circuit breakers, and idempotency everywhere. Autoscaling handles bottlenecks and hot keys. Backpressure protects downstream services and we degrade gracefully.

Trade-offs: by the CAP theorem we must choose between consistency and availability, so we choose availability with eventual consistency. Token bucket versus leaky bucket versus sliding window is a trade-off; each has pros and cons and the cost depends on the use case, so we could support all three as alternatives and let the team decide rather than picking one.

Then we add monitoring and alerting with dashboards, and logging for observability. Finally, in summary, this design is scalable, reliable, available and fault tolerant, and it can grow with the business.`,
    grades: { requirements: 2, architecture: 1, scalability: 2, tradeoffs: 1, communication: 2 },
  },
  {
    id: "sd-payment-idempotency-solid",
    questionSlug: "design-payment-idempotency",
    rubricVersion: 1,
    label: "Sound design with the key ideas; light on numbers and on the processor race",
    timeSpentSec: 35 * 60,
    answer: `Goal: a client can retry POST /charges any number of times and the customer is charged at most once. I'll assume a few hundred charges per second at peak and keys retained for 24 hours.

API: the client sends an Idempotency-Key header (a UUID it generates per logical charge) with the request. The server stores (merchant_id, key) with a hash of the request body, a status and, once finished, the response.

Flow:
1. Insert a row (merchant_id, key, request_hash, status=IN_PROGRESS) relying on a unique constraint. If the insert succeeds we own the request.
2. If the row already exists: a different request_hash means the key was reused for another charge, so return 422. Status COMPLETED means return the stored response. IN_PROGRESS means another attempt is running, so return 409 and the client retries later.
3. Call the processor, passing our own charge id as the processor's idempotency key so a retry after a timeout cannot create a second authorization there either.
4. Store the response and set COMPLETED in the same transaction as the charge record.

Partial failures: if we crash after the processor call but before saving, the row is stuck IN_PROGRESS. A recovery job picks up rows older than a few minutes and asks the processor for the status of that charge id before deciding to complete or fail them.

Storage is a Postgres table partitioned by day, so expiring keys is dropping old partitions instead of large deletes.

Trade-off: returning 409 for concurrent retries is simpler than making the second caller wait on the first, but pushes retry logic to clients. I chose it because blocking a request thread on another request's processor call ties up capacity during exactly the incidents that cause retries.`,
    grades: { requirements: 3, architecture: 4, scalability: 3, tradeoffs: 4, communication: 4 },
  },
  {
    id: "sd-url-shortener-strong",
    questionSlug: "design-url-shortener",
    rubricVersion: 1,
    label: "Sized, concrete and explicit about trade-offs",
    timeSpentSec: 42 * 60,
    answer: `## Requirements
Functional: create a short link (optionally with a custom alias and an expiry), redirect, and basic click counts. Non-functional: redirects are the hot path and must be fast (p99 under 50 ms at the edge) and highly available; creation can be slower. Out of scope: user accounts and abuse detection beyond rate limits.

Sizing: assume 100M new links a month, about 40 writes/s on average, and a 100:1 read ratio, so ~4k redirects/s average and ~20k/s at peak. Five years of links is 6B rows; at ~500 bytes each that is ~3 TB, so storage must be partitioned but is not exotic.

## API
- POST /links {url, alias?, expiresAt?} returns {code}
- GET /{code} returns 301 or 302 to the long URL, 404 if unknown, 410 if expired

## Key generation
Seven base62 characters give 3.5 trillion codes. Rather than hashing the URL (collisions, and the same URL from two users should get two links) I hand each app server a block of 10k ids from a counter service and base62-encode them, shuffled with a fixed permutation so codes are not guessable in sequence. A server that crashes wastes the rest of its block, which is fine. Custom aliases go through the same table with a unique constraint, so a taken alias fails cleanly.

## Storage and read path
Links live in a key-value store keyed by code (DynamoDB or Cassandra both fit: single-key reads, no joins). Redirects check a Redis cache first; with a skewed access pattern a cache holding the hottest ~20% of links absorbs most reads. Expiry is checked on read, and a background sweep deletes expired rows.

## Reliability
The redirect path depends only on cache and store, both replicated across zones. If the cache is down we read through to the store at higher latency. Click counting is asynchronous: the redirect emits an event to a queue and an aggregator updates counts, so analytics can never slow a redirect.

## Trade-offs
- 302 rather than 301: browsers cache a 301 forever, which would hide clicks and make expiry impossible, at the cost of more traffic to us.
- Counter blocks over hashing: no collision handling, at the cost of a small coordination service.
- Eventual consistency on click counts is acceptable; on alias creation it is not, hence the unique constraint.`,
    grades: { requirements: 5, architecture: 5, scalability: 4, tradeoffs: 5, communication: 5 },
  },
];

const behavioral: readonly GoldenCase[] = [
  {
    id: "beh-production-incident-vague",
    questionSlug: "production-incident",
    rubricVersion: 1,
    label: "Generic, no specifics, no ownership",
    timeSpentSec: 2 * 60,
    answer: `We had an outage once where the site went down for a while. The team jumped on a call and we fixed it pretty quickly. Afterwards we learned that we need to test more before deploying.`,
    grades: { situation: 1, actions: 1, impact: 1, reflection: 1, communication: 2 },
  },
  {
    id: "beh-disagreed-with-manager-we",
    questionSlug: "disagreed-with-manager",
    rubricVersion: 1,
    label: "A real situation told as 'we', with no clear outcome",
    timeSpentSec: 6 * 60,
    answer: `At my previous company our team was building a new checkout page and my manager wanted to launch it to all customers at once because of a marketing deadline. I disagreed because we had not tested it with real traffic and the old page had a lot of edge cases around discount codes.

We talked about it in a few meetings. We looked at the risks and the team discussed whether we could do a gradual rollout instead. There was a lot of back and forth with product as well because they also cared about the date. In the end we agreed on a compromise where we launched to most customers but kept the old page available for some cases.

The launch went okay overall. There were some issues with discount codes in the first week that we had to fix, but nothing too serious. I think it worked out because everybody was willing to listen.

I learned that it's important to communicate.`,
    grades: { situation: 3, actions: 2, impact: 2, reflection: 2, communication: 3 },
  },
  {
    id: "beh-biggest-mistake-solid",
    questionSlug: "biggest-technical-mistake",
    rubricVersion: 1,
    label: "Clear ownership and a real lesson; impact only partly quantified",
    timeSpentSec: 7 * 60,
    answer: `The mistake: I wrote a database migration that added a NOT NULL column with a default to our orders table, about 80 million rows, and shipped it in a normal afternoon deploy. On our database version that rewrote the whole table under a lock, and checkout requests started timing out.

I found out from our error-rate alert about four minutes into the deploy. I was the author and the person deploying, so I owned the response. I stopped the deploy, but the migration was already running and could not be cancelled safely, so I posted in the incident channel that checkout would be degraded until it finished, and asked support to pause a promotional email that was about to go out. The lock held for roughly 20 minutes.

Afterwards I wrote the postmortem. The fix itself was a pattern change: add the column as nullable, backfill in batches, then add the constraint, which I documented and turned into a lint rule in our migration tool that flags table-rewriting operations on large tables. I also added a staging step that runs migrations against a production-sized snapshot.

What I learned is that I had treated migrations as code changes when they are really operations with their own failure modes. I now ask "what lock does this take, and for how long" before I review any migration, mine or anyone else's.`,
    grades: { situation: 4, actions: 4, impact: 3, reflection: 5, communication: 4 },
  },
  {
    id: "beh-influence-without-authority-strong",
    questionSlug: "influence-without-authority",
    rubricVersion: 1,
    label: "Specific, first person, measured outcome, honest reflection",
    timeSpentSec: 8 * 60,
    answer: `Situation: I was a senior engineer on the payments team at a mid-size subscription business. Renewals that failed with a soft decline were retried by the billing platform team's scheduler on a fixed daily cadence, and our data showed most of those retries landed at times that card issuers decline more often. Involuntary churn was costing us roughly 2% of subscribers a month. The scheduler was not mine; that team had its own roadmap for the quarter.

What I did: rather than ask them to reprioritise on my word, I first ran a two-week analysis on our own decline data showing that retrying at different times and spacing by decline code would recover about a third more renewals. I wrote a one-page proposal that framed it in their terms: fewer retries in total, which also cut their processor fees. I met their tech lead one-on-one before any group meeting to hear their objections. The main one was risk to their scheduler, so I offered to build the retry policy as a pluggable strategy behind a flag myself, with their team reviewing. They agreed to a 10% experiment.

Result: after six weeks the experiment recovered 31% more failed renewals than control with 18% fewer retry attempts. Their team rolled it out to everyone, and involuntary churn dropped from about 2.0% to 1.5% a month.

Reflection: I learned that the pre-meeting mattered more than the data; their tech lead's concern was ownership, not evidence. If I did it again I would bring their on-call engineer in earlier, because the flag rollout caused one noisy alert that we could have avoided.`,
    grades: { situation: 5, actions: 5, impact: 5, reflection: 4, communication: 5 },
  },
];

const coding: readonly GoldenCase[] = [
  {
    id: "code-two-sum-brute-force",
    questionSlug: "two-sum",
    rubricVersion: 1,
    label: "Correct output but ignores the 'better than quadratic' constraint",
    timeSpentSec: 6 * 60,
    answer: `def two_sum(nums, target):
    for i in range(len(nums)):
        for j in range(i + 1, len(nums)):
            if nums[i] + nums[j] == target:
                return [i, j]
    return []

Check every pair and return the first one that adds up.`,
    grades: {
      approach: 2,
      correctness: 2,
      complexity: 1,
      edge_cases: 1,
      code_quality: 3,
      communication: 2,
    },
  },
  {
    id: "code-valid-parentheses-wrong",
    questionSlug: "valid-parentheses",
    rubricVersion: 1,
    label: "Confident and well presented, but the algorithm is wrong",
    timeSpentSec: 12 * 60,
    answer: `Approach: the string is balanced if every kind of bracket opens as many times as it closes and a count never goes negative. So I keep one counter per bracket type, which is simpler than a stack.

function isValid(s) {
  const open = { "(": 0, "[": 0, "{": 0 };
  const pairOf = { ")": "(", "]": "[", "}": "{" };
  for (const ch of s) {
    if (ch in open) {
      open[ch]++;
    } else {
      const opener = pairOf[ch];
      if (open[opener] === 0) return false;
      open[opener]--;
    }
  }
  return Object.values(open).every((count) => count === 0);
}

Complexity: O(n) time and O(1) space, since there are only three counters.

Edge cases: an empty string returns true; a string that starts with a closing bracket returns false immediately. Tests: "()" true, "()[]{}" true, "(]" false, "((" false.`,
    grades: {
      approach: 2,
      correctness: 1,
      complexity: 3,
      edge_cases: 2,
      code_quality: 4,
      communication: 4,
    },
  },
  {
    id: "code-merge-intervals-solid",
    questionSlug: "merge-intervals",
    rubricVersion: 1,
    label: "Correct, clearly explained, standard solution",
    timeSpentSec: 18 * 60,
    answer: `Idea: if the intervals are sorted by start, any interval that overlaps the one I'm building must come right after it, so a single pass after sorting is enough. A brute-force alternative compares every pair repeatedly until nothing merges, which is quadratic or worse.

def merge(intervals):
    if not intervals:
        return []
    ordered = sorted(intervals, key=lambda interval: interval[0])
    merged = [list(ordered[0])]
    for start, end in ordered[1:]:
        last = merged[-1]
        if start <= last[1]:  # closed intervals: [1,2] and [2,3] touch, so they merge
            last[1] = max(last[1], end)
        else:
            merged.append([start, end])
    return merged

Complexity: O(n log n) time for the sort, then O(n) for the pass; O(n) extra space for the output.

Edge cases: empty input, a single interval, intervals fully contained in another ([1,10] and [2,3], which is why I take the max of the ends), touching intervals, and unsorted input. I would test each of those plus a case where everything merges into one.`,
    grades: {
      approach: 4,
      correctness: 5,
      complexity: 5,
      edge_cases: 4,
      code_quality: 4,
      communication: 4,
    },
  },
  {
    id: "code-lru-cache-strong",
    questionSlug: "lru-cache",
    rubricVersion: 1,
    label: "Complete O(1) design with concurrency discussion and tests",
    timeSpentSec: 26 * 60,
    answer: `Approach: get and put both need O(1), so I need O(1) lookup and O(1) reordering. A hash map gives the lookup; a doubly linked list ordered from most to least recently used gives O(1) move-to-front and evict-from-back, as long as the map points at the list nodes. (Brute force would keep a timestamp per key and scan for the oldest on eviction, which is O(n).)

class Node:
    def __init__(self, key=None, value=None):
        self.key, self.value = key, value
        self.prev = self.next = None

class LRUCache:
    def __init__(self, capacity):
        if capacity <= 0:
            raise ValueError("capacity must be positive")
        self.capacity = capacity
        self.nodes = {}
        self.head, self.tail = Node(), Node()  # sentinels: no None checks when linking
        self.head.next, self.tail.prev = self.tail, self.head

    def get(self, key):
        node = self.nodes.get(key)
        if node is None:
            return -1
        self._unlink(node)
        self._push_front(node)
        return node.value

    def put(self, key, value):
        node = self.nodes.get(key)
        if node is not None:
            node.value = value
            self._unlink(node)
        else:
            if len(self.nodes) == self.capacity:
                oldest = self.tail.prev
                self._unlink(oldest)
                del self.nodes[oldest.key]
            node = Node(key, value)
            self.nodes[key] = node
        self._push_front(node)

    def _unlink(self, node):
        node.prev.next, node.next.prev = node.next, node.prev

    def _push_front(self, node):
        node.prev, node.next = self.head, self.head.next
        self.head.next.prev = node
        self.head.next = node

Complexity: O(1) time for get and put; O(capacity) space.

Concurrency: even get mutates the list, so a read-write lock does not help; the simple correct answer is one mutex around get and put. Under heavy contention I would shard: N independent caches each with its own lock, choosing the shard by key hash. That gives up a global LRU order (each shard evicts its own least recent), which is usually an acceptable approximation.

Edge cases and tests: capacity 1 (every new put evicts), updating an existing key must refresh recency without evicting, get of a missing key, and a sequence that checks eviction order exactly. I'd also add a randomized test against a slow reference implementation built on an ordered dict.`,
    grades: {
      approach: 5,
      correctness: 5,
      complexity: 5,
      edge_cases: 5,
      code_quality: 5,
      communication: 5,
    },
  },
];

export const GOLDEN_SET: readonly GoldenCase[] = [...systemDesign, ...behavioral, ...coding];
