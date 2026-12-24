/** A streamed page with portals, which both sides of its test render. */
import { definePortal } from '../../../../src/foundations/structures';
import { DefaultPortal, Portal } from '../../../../src/foundations/structures';
import {
  createRouteRegistry,
  Resolve,
  route,
  type Deferred,
} from '../../../../src/router';

const Modal = definePortal();

export const portalsRegistry = (value: Deferred<string>) =>
  createRouteRegistry(() => {
    route('/__stream/portals', () => (
      <main>
        <Modal />
        <DefaultPortal />
        <table>
          <tbody>
            <Resolve value={value} pending={<tr />}>
              {(text) => (
                <tr>
                  <td>
                    {text}
                    <Portal>
                      <b>default</b>
                    </Portal>
                    <Modal.render>
                      <i>named</i>
                    </Modal.render>
                  </td>
                </tr>
              )}
            </Resolve>
          </tbody>
        </table>
      </main>
    ));
  });
