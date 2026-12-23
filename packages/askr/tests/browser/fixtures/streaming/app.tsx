/**
 * The page both sides of the streamed-boundary tests render: one deferred
 * boundary inside every parent the HTML parser treats specially.
 */
import { state } from '../../../../src';
import { For } from '../../../../src/control';
import {
  createRouteRegistry,
  Resolve,
  route,
  routeData,
  type Deferred,
} from '../../../../src/router';
import { FocusPage, ShapesPage } from './shapes';

export const HOSTILE =
  '</template></script><!--/askr:d:0--><img src=x onerror="window.pwned=1">';

/** User markup that names the boundaries the page really has. */
export const FORGED =
  '<!--askr:d:0--><!--askr:d:1--><b>user</b><!--/askr:d:1-->';

/** What each deferred value resolves to; `rejected` fails instead. */
export const VALUES = {
  head: 'Name',
  rows: ['one', 'two', 'three'],
  foot: 'total',
  cells: ['left', 'right'],
  whole: 'body',
  cols: ['narrow', 'wide'],
  options: ['a', 'b'],
  grouped: ['c', 'd'],
  dots: [10, 30],
  group: 'group',
  inner: 7,
  math: 'x',
  note: 'html inside svg',
  word: 'b',
  none: [] as string[],
  outer: 'outer',
  deep: 'deep',
  rejected: 'unused',
  hostile: HOSTILE,
};

export type Values = typeof VALUES;
export type Name = keyof Values;
export type Data = { [K in Name]: Deferred<Values[K]> } & {
  only?: Name;
  /** The values of a `shapes-` or `focus-` page. */
  slots?: Deferred<string>[];
};

export interface Probe {
  clicks: string[];
  refs: Element[];
}

export const probe: Probe = { clicks: [], refs: [] };

function Rows(props: { initial: string[] }) {
  const rows = state(props.initial);
  return (
    <For each={() => rows()} by={(row) => row}>
      {(row) => (
        <tr
          data-row={row}
          ref={(node: Element | null) => {
            if (node) probe.refs.push(node);
          }}
        >
          <td>{row}</td>
          <td>
            <button
              data-rename={row}
              onClick={() =>
                rows.set(
                  rows().map((value) =>
                    value === row ? value.toUpperCase() : value
                  )
                )
              }
            >
              rename
            </button>
            <button
              data-up={row}
              onClick={() =>
                rows.set([row, ...rows().filter((value) => value !== row)])
              }
            >
              up
            </button>
            <button
              data-remove={row}
              onClick={() => {
                probe.clicks.push(row);
                rows.set(rows().filter((value) => value !== row));
              }}
            >
              remove
            </button>
          </td>
        </tr>
      )}
    </For>
  );
}

const pendingRow = (label: string) => (
  <tr class="pending">
    <td>{label}</td>
  </tr>
);

export function Page(props: { data: Data }) {
  const data = props.data;
  return (
    <main>
      <div id="forged" dangerouslySetInnerHTML={{ __html: FORGED }} />
      <table id="whole">
        <Resolve
          value={data.whole}
          pending={<tbody class="pending">{pendingRow('whole')}</tbody>}
        >
          {(value) => (
            <tbody>
              <tr>
                <td>{value}</td>
              </tr>
            </tbody>
          )}
        </Resolve>
      </table>
      <table id="grid">
        <colgroup>
          <Resolve value={data.cols}>
            {(cols) => cols.map((col) => <col class={col} />)}
          </Resolve>
        </colgroup>
        <thead>
          <Resolve value={data.head} pending={pendingRow('head')}>
            {(head) => (
              <tr>
                <th>{head}</th>
              </tr>
            )}
          </Resolve>
        </thead>
        <tbody id="rows">
          <Resolve value={data.rows} pending={pendingRow('rows')}>
            {(rows) => <Rows initial={rows} />}
          </Resolve>
        </tbody>
        <tbody id="cells">
          <tr>
            <Resolve value={data.cells} pending={<td class="pending">…</td>}>
              {(cells) => cells.map((cell) => <td>{cell}</td>)}
            </Resolve>
          </tr>
        </tbody>
        <tbody id="nested">
          <Resolve value={data.outer} pending={pendingRow('outer')}>
            {(outer) => [
              <tr>
                <td>{outer}</td>
              </tr>,
              <Resolve value={data.deep} pending={pendingRow('deep')}>
                {(deep) => (
                  <tr>
                    <td>{deep}</td>
                  </tr>
                )}
              </Resolve>,
            ]}
          </Resolve>
        </tbody>
        <tbody id="failed">
          <Resolve
            value={data.rejected}
            pending={pendingRow('rejected')}
            rejected={
              <tr>
                <td>failed</td>
              </tr>
            }
          >
            {() => null}
          </Resolve>
        </tbody>
        <tbody id="hostile">
          <Resolve value={data.hostile} pending={pendingRow('hostile')}>
            {(text) => (
              <tr title={text}>
                <td>{text}</td>
              </tr>
            )}
          </Resolve>
        </tbody>
        <tfoot>
          <Resolve value={data.foot} pending={pendingRow('foot')}>
            {(foot) => (
              <tr>
                <td>{foot}</td>
              </tr>
            )}
          </Resolve>
        </tfoot>
      </table>
      <select id="chosen" value="b">
        <Resolve value={data.options} pending={<option value="b">…</option>}>
          {(options) =>
            options.map((option) => <option value={option}>{option}</option>)
          }
        </Resolve>
      </select>
      <select id="groups">
        <optgroup label="group">
          <Resolve value={data.grouped}>
            {(options) => options.map((option) => <option>{option}</option>)}
          </Resolve>
        </optgroup>
      </select>
      <svg id="drawing" width="100" height="100">
        <Resolve value={data.dots}>
          {(dots) => dots.map((x) => <circle cx={x} cy="10" r="5" />)}
        </Resolve>
        <g>
          <Resolve value={data.group}>
            {(label) => (
              <g class={label}>
                <style>{`.${label}{}/*</svg><img src=x onerror="window.pwned=1">*/`}</style>
                <Resolve value={data.inner}>
                  {(size) => <rect y="30" width={size} height={size} />}
                </Resolve>
              </g>
            )}
          </Resolve>
        </g>
        <foreignObject y="50" width="100" height="40">
          <Resolve value={data.note}>
            {(note) => <div class="note">{note}</div>}
          </Resolve>
        </foreignObject>
      </svg>
      <math id="formula">
        <Resolve value={data.math} pending={<mi class="pending">…</mi>}>
          {(name) => [<mi>{name}</mi>, <mo>=</mo>]}
        </Resolve>
      </math>
      <p id="sentence">
        a <Resolve value={data.word}>{(word) => word}</Resolve> c
      </p>
      <ul id="empty">
        <Resolve value={data.none}>
          {(items) => items.map((item) => <li>{item}</li>)}
        </Resolve>
      </ul>
    </main>
  );
}

/**
 * Rows written directly in a `table`, which the response groups into a `tbody`
 * after its last patch, and a boundary elsewhere that can be that patch.
 */
export function TablePage(props: { data: Data }) {
  const data = props.data;
  return (
    <main>
      <table id="rows">
        <Resolve value={data.rows} pending={pendingRow('rows')}>
          {(rows) => <Rows initial={rows} />}
        </Resolve>
      </table>
      <table id="cells">
        <Resolve value={data.cells}>
          {(cells) =>
            cells.map((cell) => (
              <tr>
                <td>{cell}</td>
              </tr>
            ))
          }
        </Resolve>
        <tr>
          <td>static</td>
        </tr>
      </table>
      <p id="word">
        <Resolve value={data.word}>{(word) => word}</Resolve>
      </p>
    </main>
  );
}

export const PATH = '/__stream/page/{session}';

export function createRegistry(
  load: (session: string) => Data,
  overrides?: Data
) {
  return createRouteRegistry(() => {
    route(
      PATH,
      (params) => {
        const data = overrides ?? routeData<Data>();
        if (params.session!.includes('shapes-')) {
          return <ShapesPage values={data.slots!} />;
        }
        if (params.session!.includes('focus-')) {
          return <FocusPage values={data.slots!} />;
        }
        // A `table-` session renders the table page.
        return params.session!.startsWith('table-') ? (
          <TablePage data={data} />
        ) : (
          <Page data={data} />
        );
      },
      { loader: ({ params }) => load(params.session!) }
    );
  });
}
