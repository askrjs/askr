# Quick Start

## Run the counter

To learn how state and routing work, start with `minimal`. With Node.js 26+
and npm installed, run the following commands.

```sh
npx @askrjs/cli create minimal my-counter
cd my-counter
npm run dev
```

Open the local URL printed by the dev server. Click **Count: 0** to see
**Count: 1**. You can also focus the button and press Space.

- `src/main.tsx` starts the app and maps `/` to `Home`.
- `src/pages/home.tsx` defines `Home` and updates the count.
- `tests/counter.test.ts` checks that the count changes.

From a second terminal, run `npm run check` inside `my-counter` to lint,
typecheck, test, and build the app.

For a workspace with navigation, a sign-in page, and sample data, use
`npx @askrjs/cli create startkit my-app`. StartKit is the
[default template](../../../cli/docs/create.md).

## Button events

Use `onClick` on a native HTML `<button>`. The browser fires a `click` for
mouse, touch, and keyboard activation. The `<Button>` component from
`@askrjs/ui` handles those interactions through its `onPress` prop.

## Build the counter by hand

The following examples start from a [manual installation](installation.md).
The generated app already has a router.

### 1) Create a component

```tsx
import { state } from '@askrjs/askr';

export function Counter() {
  const [count, setCount] = state(0);

  return (
    <button onClick={() => setCount((prev) => prev + 1)}>
      Count: {count()}
    </button>
  );
}
```

Calling `count()` during render subscribes `Counter` to the state cell. The
component re-renders when it changes. A function child such as
`{() => count()}` instead creates a binding that updates its DOM node without
re-running the surrounding component.

### 2) Mount an island

Use islands for a single mounted component (no router).

```tsx
import { createIsland } from '@askrjs/askr/boot';
import { Counter } from './Counter';

createIsland({
  root: document.body,
  component: Counter,
});
```

### 3) Optional: add SPA routing

Use router subpath APIs when you need navigation.

```tsx
import { createSPA } from '@askrjs/askr/boot';
import { createRouteRegistry, route, Link } from '@askrjs/askr/router';

function Home() {
  return (
    <div>
      <h1>Home</h1>
      <Link href="/about">About</Link>
    </div>
  );
}

function About() {
  return <h1>About</h1>;
}

const registry = createRouteRegistry(() => {
  route('/', () => <Home />);
  route('/about', () => <About />);
});

await createSPA({
  root: document.getElementById('app')!,
  registry,
});
```

`createSPA()` already mounts the current browser URL when it matches one of the provided routes. Use `navigate(path)` later for user-driven transitions.

### 4) Async data pattern

Components render synchronously. Data a page needs before it renders belongs
in a route `loader`, read with `routeData()`; see the
[router reference](../reference/router.md#routedata-defer-and-resolve). For
component-owned async work that can load after the first render, use
`resource()`:

```tsx run=quick-start-user
import { resource } from '@askrjs/askr/resources';

function User({ id }: { id: string }) {
  const user = resource(
    async ({ signal }) => {
      const res = await fetch(`/api/users/${id}`, { signal });
      return res.json();
    },
    [id]
  );

  if (user.error) return <div>Failed to load user</div>;
  if (user.pending || !user.value) return <div>Loading...</div>;
  return <div>{user.value.name}</div>;
}
```

## Next

- [State Guide](../guides/state.md)
- [Router Guide](../guides/router.md)
- [Resources Guide](../guides/resources.md)
- [API Overview](../reference/api.md)
