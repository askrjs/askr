import { state } from "@askrjs/askr";

export default function Home() {
  const [count, setCount] = state(0);

  return (
    <main>
      <h1>Askr counter</h1>
      <button type="button" onClick={() => setCount((value) => value + 1)}>
        Count: {count()}
      </button>
    </main>
  );
}
