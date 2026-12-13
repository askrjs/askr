import { store } from '@askrjs/askr';
import {
  VirtualList,
  type VirtualListApi,
} from '../../../../../src/components/virtual-list';
import {
  VirtualTable,
  type VirtualTableApi,
} from '../../../../../src/components/virtual-table';
import { mount, settle } from '../../_mount';

type Row = { id: string };

export default function storeRows(root: HTMLElement) {
  const list = { current: null as VirtualListApi<Row> | null };
  const table = { current: null as VirtualTableApi<Row> | null };
  const getKey = (row: Row) => row.id;
  const getRowHeight = (row: Row) => (row.id === 'A' ? 30 : 40);
  let rows!: Row[];
  function View() {
    rows = store([{ id: 'A' }, { id: 'B' }]);
    return (
      <>
        <VirtualList
          items={rows}
          getKey={getKey}
          rowHeight={30}
          getRowHeight={getRowHeight}
          rowComponent={({ item }) => <span>{item.id}</span>}
          apiRef={list}
        />
        <VirtualTable
          aria-label="Records"
          rows={rows}
          getKey={getKey}
          rowHeight={30}
          headerHeight={30}
          columns={[
            {
              id: 'id',
              header: 'ID',
              cellComponent: ({ row }) => <span>{row.id}</span>,
            },
          ]}
          apiRef={table}
        />
      </>
    );
  }
  mount(<View />, root);
  return {
    append: async () => {
      rows.push({ id: 'C' });
      await settle();
    },
    reverse: async () => {
      rows.reverse();
      await settle();
    },
    rename: async () => {
      rows[0]!.id = 'D';
      await settle();
    },
    counts: () => [list.current?.getItemCount(), table.current?.getRowCount()],
    select: async (key: string) => {
      table.current!.selectRowByKey(key);
      await settle();
      return table.current!.getSelectedRowIndex();
    },
  };
}
