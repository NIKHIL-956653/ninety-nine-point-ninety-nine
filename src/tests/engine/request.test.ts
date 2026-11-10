import { describe, expect, it } from 'vitest';
import { DEFAULT_TIMEOUT_MS, Request, type RequestSpec, Status, TRACE_EVERY, isFailure, statusClass } from '../../engine/core/Request';

const request = (overrides: Partial<RequestSpec> = {}): Request =>
  new Request({ id: 1, kind: 'read', weight: 1, bornMs: 0, ...overrides });

describe('Status', () => {
  it('classifies by hundreds', () => {
    expect(statusClass(Status.Ok)).toBe('2xx');
    expect(statusClass(Status.Found)).toBe('3xx');
    expect(statusClass(Status.NotFound)).toBe('4xx');
    expect(statusClass(Status.Timeout)).toBe('5xx');
  });

  it('availability counts 5xx and timeouts, not ordinary 4xx', () => {
    expect(isFailure(Status.Ok)).toBe(false);
    expect(isFailure(Status.MovedPermanently)).toBe(false);
    expect(isFailure(Status.NotFound)).toBe(false);
    expect(isFailure(Status.ServerError)).toBe(true);
    expect(isFailure(Status.Unavailable)).toBe(true);
    expect(isFailure(Status.Timeout)).toBe(true);
  });

  it('a 4xx on a functional-requirement endpoint is a failure, and so is a shed 429', () => {
    expect(isFailure(Status.NotFound, true)).toBe(true);
    expect(isFailure(Status.MethodNotAllowed, true)).toBe(true);
    expect(isFailure(Status.Ok, true)).toBe(false);
    expect(isFailure(Status.TooManyRequests)).toBe(true);
  });
});

describe('Request', () => {
  it('fills defaults', () => {
    const r = request();
    expect(r.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
    expect(r.priority).toBe(0);
    expect(r.bytes).toBe(0);
    expect(r.terminal).toBe(false);
    expect(r.latencyMs).toBeUndefined();
    expect(r.zombie).toBe(false);
  });

  it('takes one terminal status and keeps it', () => {
    const r = request({ bornMs: 100 });
    expect(r.complete(Status.Ok, 142.5)).toBe(true);
    expect(r.complete(Status.ServerError, 900)).toBe(false);
    expect(r.status).toBe(Status.Ok);
    expect(r.latencyMs).toBe(42.5);
  });

  it('does not time out at or before its deadline', () => {
    const r = request({ bornMs: 1_000 });
    expect(r.expire(4_000)).toBe(false);
    expect(r.terminal).toBe(false);
  });

  it('times out as 504 at exactly bornMs + timeoutMs, whenever the scan notices', () => {
    const r = request({ bornMs: 1_000, timeoutMs: 500 });
    expect(r.expire(1_550)).toBe(true);
    expect(r.status).toBe(Status.Timeout);
    expect(r.latencyMs).toBe(500);
    expect(r.expire(2_000)).toBe(false);
  });

  it('becomes a zombie only if a node still holds it when the client gives up', () => {
    const queued = request();
    queued.enter('app-1', 10);
    queued.expire(3_050);
    expect(queued.zombie).toBe(true);

    const onTheWire = request();
    onTheWire.expire(3_050);
    expect(onTheWire.zombie).toBe(false);
    expect(onTheWire.status).toBe(Status.Timeout);
  });

  it('a request that already finished cannot time out', () => {
    const r = request();
    r.complete(Status.Ok, 40);
    expect(r.expire(10_000)).toBe(false);
    expect(r.status).toBe(Status.Ok);
  });

  it('fork splits weight off into a twin and conserves the total', () => {
    const bundle = request({ id: 7, weight: 33.3, key: 12, mix: { kind: 'read', share: 1, endpoint: 'GET /feed', bytes: 2_048 }, priority: 1, timeoutMs: 800 });
    const failed = bundle.fork(1);
    expect(failed.weight).toBe(1);
    expect(bundle.weight).toBeCloseTo(32.3, 12);
    expect(failed).toMatchObject({ id: 7, kind: 'read', key: 12, endpoint: 'GET /feed', bytes: 2_048, priority: 1, timeoutMs: 800 });
    expect(failed.terminal).toBe(false);
  });

  it('samples one request in 200 for tracing, by id', () => {
    const ids = Array.from({ length: 1_000 }, (_, id) => id);
    expect(ids.filter((id) => request({ id }).traced)).toEqual([0, 200, 400, 600, 800]);
    expect(TRACE_EVERY).toBe(200);
  });

  it('a traced request records one span per hop; an untraced one records none', () => {
    const traced = request({ id: 200 });
    traced.enter('lb', 0);
    traced.leave(0, 1);
    traced.enter('app-1', 3);
    traced.leave(15, 35);
    expect(traced.hops).toEqual([
      { nodeId: 'lb', enterMs: 0, queueWaitMs: 0, serviceMs: 1, exitMs: 1 },
      { nodeId: 'app-1', enterMs: 3, queueWaitMs: 12, serviceMs: 20, exitMs: 35 },
    ]);
    expect(traced.nodeId).toBeUndefined();

    const untraced = request({ id: 201 });
    untraced.enter('lb', 0);
    untraced.leave(0, 1);
    expect(untraced.hops).toEqual([]);
  });

  it('a forked twin carries the trace so far', () => {
    const traced = request({ id: 400, weight: 10 });
    traced.enter('app-1', 0);
    traced.leave(0, 20);
    expect(traced.fork(2).hops).toEqual(traced.hops);
  });
});
