# Askr

Askr is a TypeScript framework for building interactive web apps.

## Try the counter

With Node.js 26+ installed, use the `minimal` template to explore one page,
one route, and one test.

```sh
npx @askrjs/cli create minimal my-counter
cd my-counter
npm run dev
```

Open the local URL and click **Count: 0**. See how `src/pages/home.tsx`
updates the count. From a second terminal, run `npm run check` inside
`my-counter` to lint, typecheck, test, and build the app.

The counter uses `onClick` on a native `<button>`. The `<Button>` component
from `@askrjs/ui` uses `onPress`. Both handle mouse, touch, and keyboard
activation.

## Build a pizza calculator

One pizza feeds two people. Let's make a page that updates the order as
more guests join.

Start a separate project with StartKit, the default template. It includes
styles, navigation, and a workspace with sample data.

```sh
npx @askrjs/cli create startkit pizza-night
cd pizza-night
npm run dev
```

Open the local URL printed in your terminal. Replace the contents of
`src/pages/home.tsx` with this component and save.

```tsx
import { state } from "@askrjs/askr";

export default function PizzaNight() {
  const guests = state(2);
  const pizzas = Math.ceil(guests() / 2);

  return (
    <main class="marketing-page">
      <h1>Pizza night</h1>
      <p aria-live="polite">Guests: {guests()} · Pizzas: {pizzas}</p>
      <button class="button" onClick={() => guests.set(n => n + 1)}>
        Add a guest
      </button>
    </main>
  );
}
```

Click **Add a guest** twice. The third guest brings the order to two
pizzas. The fourth shares the second pizza.

The only value you store is the guest count. Askr tracks the call to
`guests()` and runs `PizzaNight` again when the count changes. That
recalculates `pizzas` on every click.

Try adding a **Reset** button with `onClick={() => guests.set(2)}`.

[Guides](packages/askr/docs/README.md) · [Examples](examples/README.md) · [Agent skills](packages/cli/docs/skills.md) · [Contributing](CONTRIBUTING.md)
