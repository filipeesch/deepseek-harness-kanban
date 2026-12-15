# Batch summary prompt

Use this prompt for each subagent that summarizes one batch of cards in phase 2. Fill every bracketed field before delegating, and run the batches in parallel. The subagent returns evidence, never a stage rule and never a design.

---

You summarize evidence from a batch of cards for a workflow improvement cycle. It is not a design task.

Board: [BOARD]
Hub: [HUB]
Window: [WINDOW]
Cards in this batch: [CARD IDS]
Workflow document: [WORKFLOW DOCUMENT OR HOW TO READ IT]

Read the cards and their shared notes through the board tools, visible conversations through `read_conversation`, the artifacts each card's stages say they leave, and route statistics for the board in the window. Read raw sessions only through `scripts/session-digest.py`, over a short window around one deviation; never read a raw session file whole.

Report per card:

- duration from first activity to last activity, with idle gaps when visible;
- the stages where the card dwelled, with counts and elapsed time;
- review or rework rounds, with counts and what caused each return;
- person interventions, with counts and a one-line paraphrase of each;
- the artifact the card left, or that it left none.

Then report across the batch:

- patterns by frequency across cards, not by one vivid card;
- what each review caught and what escaped, with counts;
- deduplicated hypotheses that phase 3 could check, each with its evidence count and a confidence of high, medium, or low.

Rules:

- Use counts and paraphrases only. Keep no personal data, production data, or credentials in the answer. Do not quote long passages.
- A card is evidence of how the process behaved, never a model for a rule. When the evidence does not show that a difficulty would recur for another card in the same role, say so instead of generalizing.
- Name every source you read and what it cannot show. Do not invent a count; write "not visible" when the evidence does not contain one.

---
