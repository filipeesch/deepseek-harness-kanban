import { describe, expect, it } from 'vitest';
import { productToolDefinitions } from '../../src/host/tools/index.js';
import { PRODUCT_TOOL_NAMES } from '../../src/host/tools/names.js';
import { CoordinationPlans } from '../../src/host/coordination.js';
import type { PlanFilePort } from '../../src/shared/ports.js';

function stub<T>(): T {
  return new Proxy({}, { get: () => () => undefined }) as T;
}

/** The plan tools are declared whenever the composition binds their port, so the contract composes it. */
const plans: PlanFilePort = { write: stub(), patch: stub() };

/** The coordination plan tools are declared whenever the composition binds the service. */
const coordinationPlans = new CoordinationPlans(stub());

describe('the product tool name list', () => {
  it('names exactly the tools the plugin registers', () => {
    const conversations = stub<import('../../src/host/tools/conversation.js').ConversationTranscriptPorts>();
    const definitions = productToolDefinitions(stub(), stub(), stub(), { plans, coordinationPlans, conversations });
    expect(definitions.map(definition => definition.name).sort()).toEqual([...PRODUCT_TOOL_NAMES].sort());
  });

  it('names no duplicate', () => {
    expect(new Set(PRODUCT_TOOL_NAMES).size).toBe(PRODUCT_TOOL_NAMES.length);
  });

  it('retires the relation tools', () => {
    expect(PRODUCT_TOOL_NAMES).not.toContain('create_relation');
    expect(PRODUCT_TOOL_NAMES).not.toContain('delete_relation');
  });

  it('declares neither plan family when the composition binds no service', () => {
    const definitions = productToolDefinitions(stub(), stub(), stub(), {});
    const names = definitions.map(definition => definition.name);
    for (const name of [
      'write_plan', 'patch_plan',
      'create_coordination_plan', 'list_coordination_plans', 'get_coordination_plan',
      'validate_coordination_plan', 'patch_coordination_plan', 'start_coordination_plan', 'stop_coordination_plan',
      'read_conversation', 'get_conversation_digest',
    ]) {
      expect(names, name).not.toContain(name);
    }
  });
});
