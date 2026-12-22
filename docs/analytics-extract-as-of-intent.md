# What can the analytics extract reconstruct?

[Russell’s decision, 30 September 2026](https://linear.app/chewcorp/issue/CCP-649#comment-d474654b-e683-4381-81f7-cb76a4d72f3d) records that no current consumer needs an as-of snapshot. CCP-649 authorises documentation only. No implementation is authorised.

## What the watermark means

Let T be the manifest’s `extraction_timestamp`. The extract [reads each table and then counts each separately](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/analytics-extract.ts#L349-L360).

- **Prompts.** Only [membership by recorded creation time](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/store.ts#L253-L259) is bounded as of T (`created_at <= T`). All fields, including status, are as read.
- **Responses.** [Membership and all fields](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/store.ts#L268-L272) are as read. A response written after T can appear in this slot.
- **Counts.** Each [source count](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/store.ts#L276-L291) uses its table’s filter at count time. Matching counts cannot establish a shared snapshot of committed rows at T.

## Three limits

1. **Write timing.** The token handler [takes the request clock after looking up the prompt](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/index.ts#L75-L80) and [passes it to the writer](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/index.ts#L116-L124). The scheduler [takes its own time](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/scheduler.ts#L184) for [prompt creation](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/scheduler.ts#L259-L262). Either timestamp can precede T even if the write commits after the read. A later timestamp query can therefore include a row the export never saw.
2. **Prompt status.** The writer [saves the response before marking the prompt answered](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/record-response.ts#L112-L124). The [status update](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/store.ts#L124-L126) overwrites the prior value without recording a version. A prompt can still read `sent` when the response is already visible, or show `answered` for a transition after T.
3. **Answer edits.** The prompted response ID stays tied to the prompt. An [upsert](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/store.ts#L144-L165) replaces the answer and `submitted_at` on that row. An edit after T can hide a pre-existing answer from the [optional D1 comparison](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/scripts/verify-analytics-extract.sh#L416-L417), which [filters by timestamp](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/scripts/verify-analytics-extract.sh#L344-L351). Conversely, `observed_at` can date back to prompt delivery, before any answer existed. [Declining deletes the response](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/src/record-response.ts#L246-L247).

[Migration 0006](https://github.com/chewcorp/checkin/blob/dbbaf534dc5e286211959150078c1105d7d9f48a/migrations/0006_response_first_submitted_at.sql#L1-L6) added `first_submitted_at` for the burden median. The upsert preserves this first request timestamp on edits. Older rows inherited the latest submission known at migration, which may postdate the first answer. The extract neither selects nor filters on this field.

## Undecided options

1. **Commit-time columns.** Use database write times for membership. As the [14 September correction](https://github.com/chewcorp/checkin/issues/62#issuecomment-5660484374) explains, moving the clock alone leaves edits free to move the cutoff value. A separate response `created_at` would be set once on insert and preserved on conflict. Backfill remains open. This would track membership without recovering overwritten answers.
2. **Version prompt changes.** Timestamp transitions such as answer and expiry. Historical rows need a backfill decision.
3. **Derive status at export.** Infer answers from responses with `submitted_at <= T`. Edits undermine that test, and it cannot infer delivery failure.
4. **Read transactionally.** Put the four reads in one `D1.batch()` to keep them consistent with each other. That cannot recover earlier state at T.
