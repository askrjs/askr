/**
 * Tables with a boundary where the parser would open or close an element by
 * itself. A settled page is the reference for each.
 */
import { Resolve, type Deferred } from '../../../../src/router';

const row = (text: string) => (
  <tr>
    <td>{text}</td>
  </tr>
);
const head = (
  <thead>
    <tr>
      <th>head</th>
    </tr>
  </thead>
);
const body = (text: string) => <tbody>{row(text)}</tbody>;
const foot = <tfoot>{row('foot')}</tfoot>;
const col = (name: string) => <col class={name} />;
const template = <template class="spare" />;
/** Content the response must not take out of the page once it is in. */
const probe = (
  <tbody data-probe="">
    <tr>
      <td>
        <iframe />
      </td>
    </tr>
  </tbody>
);

/** Stands for one boundary of a shape. */
export type Slot = (
  content: () => unknown,
  pending?: unknown
) => ReturnType<typeof row>;

export const SHAPES: Record<string, (slot: Slot) => unknown> = {
  'probe-for-a-pending-row': (slot) => (
    <table>
      {slot(() => probe, row('wait'))}
      {slot(() => row('b'), row('wait'))}
    </table>
  ),
  'probe-caption-for-a-pending-row': (slot) => (
    <table>
      {slot(
        () => (
          <caption data-probe="">title</caption>
        ),
        row('wait')
      )}
      {slot(() => row('b'), row('wait'))}
    </table>
  ),
  'probe-after-rows': (slot) => (
    <table>
      {row('static')}
      {slot(() => probe)}
    </table>
  ),
  'thead-after-rows': (slot) => (
    <table>
      {row('static')}
      {slot(() => head)}
    </table>
  ),
  'tbody-after-rows': (slot) => (
    <table>
      {row('static')}
      {slot(() => body('a'), row('wait'))}
    </table>
  ),
  'tfoot-between-rows': (slot) => (
    <table>
      {row('before')}
      {slot(() => foot)}
      {row('after')}
    </table>
  ),
  'sections-twice': (slot) => (
    <table>
      {row('static')}
      {slot(() => head)}
      {slot(() => body('b'), row('wait'))}
      {slot(() => row('c'))}
    </table>
  ),
  'col-alone': (slot) => <table>{slot(() => col('a'))}</table>,
  'cols-then-rows': (slot) => (
    <table>
      {slot(() => [col('a'), col('b')])}
      {row('after')}
    </table>
  ),
  'style-and-script-between-boundaries': (slot) => (
    <table>
      {slot(() => row('a'))}
      <style>{'.spare{}'}</style>
      <script type="text/plain">spare</script>
      {slot(() => row('b'))}
    </table>
  ),
  'col-before-col': (slot) => (
    <table>
      {slot(() => col('a'))}
      {col('b')}
    </table>
  ),
  'col-beside-col': (slot) => (
    <table>
      {slot(() => col('a'), col('wait'))}
      {slot(() => col('b'), col('wait'))}
    </table>
  ),
  'col-before-colgroup': (slot) => (
    <table>
      {slot(() => col('a'))}
      <colgroup>{col('b')}</colgroup>
    </table>
  ),
  'col-after-rows': (slot) => (
    <table>
      {row('static')}
      {slot(() => col('a'))}
    </table>
  ),
  'nothing-for-a-col': (slot) => <table>{slot(() => [], col('wait'))}</table>,
  'rows-for-a-col': (slot) => (
    <table>{slot(() => row('a'), col('wait'))}</table>
  ),
  'rows-after-col': (slot) => (
    <table>
      {col('static')}
      {slot(() => row('a'))}
      {row('after')}
    </table>
  ),
  'section-after-col': (slot) => (
    <table>
      {col('static')}
      {slot(() => head)}
    </table>
  ),
  'template-between-rows': (slot) => (
    <table>
      {slot(() => row('a'))}
      {row('before')}
      {template}
      {row('after')}
    </table>
  ),
  'template-between-boundaries': (slot) => (
    <table>
      {slot(() => row('a'))}
      {template}
      {slot(() => row('b'))}
    </table>
  ),
  'template-in-a-boundary': (slot) => (
    <table>{slot(() => [row('a'), template, row('b')], row('wait'))}</table>
  ),
  'template-before-a-boundary': (slot) => (
    <table>
      {row('before')}
      {template}
      {slot(() => row('a'), row('wait'))}
    </table>
  ),
  'inside-a-template': (slot) => (
    <template>
      {slot(
        () => (
          <p>a</p>
        ),
        <p>wait</p>
      )}
      <table>
        {slot(() => row('b'), row('wait'))}
        {row('after')}
      </table>
    </template>
  ),
};

/** The number of boundaries the shapes hold together. */
export const SLOTS = (() => {
  let count = 0;
  for (const shape of Object.values(SHAPES)) {
    shape(() => {
      count++;
      return null as never;
    });
  }
  return count;
})();

export function ShapesPage(props: { values: Deferred<string>[] }) {
  let index = 0;
  return (
    <main>
      {Object.entries(SHAPES).map(([name, shape]) => (
        <div id={name}>
          {shape((content, pending) => (
            <Resolve
              value={props.values[index++]!}
              pending={pending as never}
              rejected={null}
            >
              {() => content() as never}
            </Resolve>
          ))}
        </div>
      ))}
    </main>
  );
}

/** A field in each row the response moves, for the focus tests. */
export function FocusPage(props: { values: Deferred<string>[] }) {
  const field = (name: string) => (
    <tr>
      <td>
        <input id={name} />
      </td>
    </tr>
  );
  return (
    <main>
      <table id="after">
        <Resolve value={props.values[0]!}>{() => row('a')}</Resolve>
        {field('static')}
      </table>
      <table id="patched">
        <Resolve value={props.values[1]!}>{() => field('streamed')}</Resolve>
      </table>
      <table id="split">
        {row('before')}
        <Resolve value={props.values[2]!}>{() => head}</Resolve>
        <tr>
          <td>
            <div id="editable" contentEditable="true">
              editable text
            </div>
          </td>
        </tr>
      </table>
      <p>
        <Resolve value={props.values[3]!}>{(value) => value}</Resolve>
      </p>
    </main>
  );
}
