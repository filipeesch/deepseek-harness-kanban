import { afterEach, describe, expect, it } from 'vitest';
import { hubSkillEligibilityFacts, scheduleEntries } from '../../src/index.js';
import { hubSkillEligibilityFingerprint } from '../../src/host/hub-skills/eligibility.js';
import { countStructuredClones, freezeStoredState, isHubClone } from '../support/repository-view-guards.js';
import { fixture, taskWithConversation } from './helpers.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

describe('read-only Hub list consumers', () => {
  it('reads schedule entries and eligibility facts without copying a Hub', async () => {
    const f = await fixture();
    cleanups.push(async () => { await f.close(); });
    await taskWithConversation(f.app, { projectId: f.project.id, boardId: f.board.id, title: 'Eligible', description: '' });
    const unfreeze = freezeStoredState(f.hubs);
    try {
      const factsBefore = hubSkillEligibilityFacts(f.hubs, f.app.locator);
      const fingerprintBefore = hubSkillEligibilityFingerprint(factsBefore);
      const counter = countStructuredClones();
      let entries: ReturnType<typeof scheduleEntries>;
      let factsAfter: ReturnType<typeof hubSkillEligibilityFacts>;
      try {
        entries = scheduleEntries(f.hubs);
        factsAfter = hubSkillEligibilityFacts(f.hubs, f.app.locator);
        await f.hubs.saveSettings({}, undefined);
        await new Promise(resolve => setTimeout(resolve, 0));
      } finally { counter.restore(); }
      expect(entries).toEqual([]);
      expect(counter.calls.filter(call => isHubClone(call.value))).toHaveLength(0);
      expect(hubSkillEligibilityFingerprint(factsAfter)).toBe(fingerprintBefore);
      expect(hubSkillEligibilityFingerprint(hubSkillEligibilityFacts(f.hubs, f.app.locator))).toBe(fingerprintBefore);
    } finally { unfreeze(); }
  });
});

