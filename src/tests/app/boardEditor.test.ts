import { describe, expect, it } from 'vitest';
import { BoardEditor } from '../../app/BoardEditor';
import { moreCounters } from '../../levels/worlds/w0-foundations/L0_3_MoreCounters';
import { oneLedgerLevel } from '../../levels/worlds/w0-foundations/L0_5_OneLedger';
import { theSlaContract } from '../../levels/worlds/w0-foundations/L0_7_TheSlaContract';

const ranges = (editor: BoardEditor) => {
  const sign = editor.board.nodes.find((node) => node.id === 'sign');
  return sign?.type === 'static-router' ? sign.config.ranges : [];
};

describe('BoardEditor', () => {
  it('places from the toolbox only what the level allows, on the grid, clear of other cards, with its own id', () => {
    let changes = 0;
    const editor = new BoardEditor(moreCounters, () => changes++);
    expect(editor.place('load-balancer', 100, 100)).toBeUndefined(); // not in 0.3's toolbox
    const first = editor.place('app-server', 1925, 965); // on top of Counter 1
    const second = editor.place('app-server', 1925, 965);
    expect([first, second]).toEqual(['app-server-1', 'app-server-2']);
    const placed = editor.board.nodes.filter((node) => node.id.startsWith('app-server-'));
    expect(placed.every((node) => node.x % 24 === 0 && node.y % 24 === 0)).toBe(true);
    expect(placed[0]?.y).not.toBe(placed[1]?.y);
    expect(changes).toBe(2);
  });

  it('undo steps back one edit at a time, down to the level board', () => {
    const editor = new BoardEditor(moreCounters, () => undefined);
    editor.removeNode('counter2');
    editor.connect('sign', 'ledger');
    expect(editor.board.nodes.map((node) => node.id)).not.toContain('counter2');
    editor.undo();
    expect(editor.board.links.some((link) => link.from === 'sign' && link.to === 'ledger')).toBe(false);
    editor.undo();
    expect(editor.board).toEqual(moreCounters.board);
    editor.undo(); // nothing left to undo
    expect(editor.board).toEqual(moreCounters.board);
  });

  it("keeps a Static Router's ranges in step with its wires", () => {
    const editor = new BoardEditor(moreCounters, () => undefined);
    expect(ranges(editor)).toEqual([{ upTo: 13, to: 'counter1' }, { upTo: 26, to: 'counter2' }]);
    const third = editor.place('app-server', 1920, 1440) ?? '';
    editor.connect('sign', third);
    expect(ranges(editor)).toEqual([{ upTo: 13, to: 'counter1' }, { upTo: 19, to: 'counter2' }, { upTo: 26, to: third }]);
    editor.removeWire('sign', 'counter2');
    expect(ranges(editor)).toEqual([{ upTo: 13, to: 'counter1' }, { upTo: 26, to: third }]);
    editor.removeNode('counter1');
    expect(ranges(editor)).toEqual([{ upTo: 26, to: third }]);
  });

  it('a new store joins the level dataset, and a new server ships with the routes the old ones have', () => {
    const ledgers = new BoardEditor(oneLedgerLevel, () => undefined);
    const storeId = ledgers.place('sql-db', 2400, 1080);
    const store = ledgers.board.nodes.find((node) => node.id === storeId);
    expect(store?.type === 'sql-db' && store.config.dataset).toBe('ledger');

    const shop = new BoardEditor(theSlaContract, () => undefined);
    const serverId = shop.place('app-server', 1920, 1300);
    const server = shop.board.nodes.find((node) => node.id === serverId);
    expect(server?.type === 'app-server' && server.config.routes?.length).toBe(6);
  });

  it('configure merges into the node config; wire settings land on the link', () => {
    const editor = new BoardEditor(moreCounters, () => undefined);
    editor.configure('counter2', { tier: 'XL', monthlyCost: 320 });
    const counter = editor.board.nodes.find((node) => node.id === 'counter2');
    expect(counter?.type === 'app-server' && [counter.config.tier, counter.config.monthlyCost]).toEqual(['XL', 320]);
    editor.setWire('customers', 'sign', true);
    expect(editor.board.links.find((link) => link.from === 'customers')?.tls).toBe(true);
    expect(moreCounters.board.links[0]?.tls).toBeUndefined(); // the level itself is untouched
  });
});
