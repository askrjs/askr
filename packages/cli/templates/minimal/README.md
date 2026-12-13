# {{appName}}

Run `npm run dev`, open the local URL, and click **Count: 0**. Try pressing
Space with the button focused.

In `src/main.tsx`, `createSPA` mounts the page registered for `/`.
In `src/pages/home.tsx`, `state(0)` creates the counter. The button reads
`count()` and calls `setCount` when activated.

Try incrementing by two. Run `npm test` to see the old expectation fail,
update `tests/counter.test.ts`, then run `npm run check`.
