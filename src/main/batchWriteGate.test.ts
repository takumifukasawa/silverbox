import { describe, it, expect, vi } from 'vitest';
import { BatchWriteGate } from './batchWriteGate';

describe('BatchWriteGate', () => {
  it('lets a close through at once when nothing is being written', () => {
    const gate = new BatchWriteGate();
    const onIdle = vi.fn();
    expect(gate.requestClose(onIdle)).toBe(true);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('holds a close until the in-flight write finishes, then calls back once', () => {
    const gate = new BatchWriteGate();
    gate.begin();
    const onIdle = vi.fn();
    expect(gate.requestClose(onIdle)).toBe(false);
    expect(gate.requestClose(onIdle)).toBe(false);
    expect(onIdle).not.toHaveBeenCalled();
    gate.end();
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('refuses to start a new write while a close is waiting', () => {
    const gate = new BatchWriteGate();
    gate.begin();
    gate.requestClose(() => {});
    expect(() => gate.begin()).toThrow(/closing/);
    gate.end();
    // the close has gone through; a new window starts with an open gate
    expect(() => gate.begin()).not.toThrow();
  });

  it('waits for every overlapping write', () => {
    const gate = new BatchWriteGate();
    gate.begin();
    gate.begin();
    const onIdle = vi.fn();
    gate.requestClose(onIdle);
    gate.end();
    expect(onIdle).not.toHaveBeenCalled();
    gate.end();
    expect(onIdle).toHaveBeenCalledTimes(1);
  });
});
