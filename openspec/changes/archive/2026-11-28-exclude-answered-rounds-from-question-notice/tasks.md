# Tasks

## 1. Correlate form replies and select the notice

- [x] 1.1 Carry the submitted round's identity on a versioned, unique native prompt request ID for both text-only answers and answers with attachments. Use the queued human reply path and keep text, attachment order, scoped-session routing, and admission failure handling. Extend dock and delivery adapter tests to assert the target round, one prompt in each case, and draft restoration after rejected admission.
- [x] 1.2 Filter the entering step's notice candidates by exact conversation round IDs from recognized human prompt metadata before formatting or applying limits. Extend the host notice tests to cover no notice for the only open round, remaining rounds including ones with identical question text, multiple answers in one batch, ordinary and malformed identities, conversation isolation, and consistency of retained round IDs and overflow text. Assert replies and the live round projection are not modified by the injector.

## 2. Verify the composed flow

- [x] 2.1 Use an isolated DSH profile with deterministic replay to submit an answer while retirement is held back. Verify a text-only answer to the sole open round produces a human reply without a notice event or transcript row; verify an answer with a file among multiple open rounds preserves the single reply and its attachment and lists only the remaining rounds. Exercise task and ordinary chat contexts across these scenarios. Capture the transcript result under ignored verification evidence, not in Git.
- [x] 2.2 Run the affected browser question submission regression and the project check (pnpm run check); rerun strict OpenSpec validation and ensure the installed artifact version is bumped according to the repository release instructions.
