# Structured Questions Delta

## ADDED Requirements

### Requirement: Readable overflow on question pages

The full Markdown context, question, and answer content SHALL share one native vertical scrolling surface. Short content SHALL fit naturally without an extra scrolling region. A page without context SHALL NOT display an empty context block. The conversation-based bounds, fixed controls in the normal dock, and control reachability in the compact fallbacks SHALL continue to follow Fixed question panel above the composer. The question context SHALL NOT have a separate scroller or disclosure control.

When the active question's scroll surface overflows, it SHALL be reachable in the keyboard tab order before the answer controls, have an accessible name and a visible focus indicator, and accept native keyboard scrolling. A surface that fits SHALL NOT add a tab stop. Next and Back entering an overflowing question page SHALL show the beginning of that page and focus its active scroller without scrolling the surrounding conversation.

In the normal dock, the panel SHALL show a theme-aware, non-interactive **More below** cue at the lower edge of the body only while the question is entirely below the visible body and more content can be scrolled. The cue SHALL disappear when the question enters view or the scroll reaches its end. It SHALL NOT take focus, shift the body or footer, obscure the question or its focus indicator, or depend on the visibility of the system scrollbar. The cue SHALL be painted with the body surface secondary label color, or an equivalent that keeps at least 4.5:1 contrast against that surface in both appearances.

#### Scenario: Read and answer a long question in an embedded conversation
- **WHEN** a Markdown explanation is longer than the available body in an embedded conversation, including in a taller browser window
- **THEN** the panel fits the actual conversation with the composer and other dock entries accounted for
- **AND** the header and footer remain visible in normal docked mode
- **AND** the first and last lines of the explanation and the answer controls are reachable on the same surface with wheel, trackpad, or touch without scrolling the transcript or outer page

#### Scenario: Discover and read an overflowing question using the keyboard
- **WHEN** a keyboard user tabs forward from the header of an expanded question with overflow
- **THEN** focus reaches the named scroll surface with a visible indicator before any answer control
- **AND** native keyboard scroll commands let the user read the explanation before answering

#### Scenario: Enter an overflowing question with Next or Back
- **WHEN** the user navigates to an overflowing question page with Next or Back
- **THEN** the scroll surface starts at the top and receives focus instead of skipping to the question below the explanation
- **AND** existing answers and notes remain intact

#### Scenario: See the cue only while the question is below the body
- **WHEN** the question is entirely below an overflowing body in the normal dock
- **THEN** the panel shows **More below** without changing the body or footer geometry
- **AND** the cue is hidden as soon as the question enters view or the body reaches the end

#### Scenario: Show short or context-free questions without extra chrome
- **WHEN** a short page fits in its dock or a legacy page without context is displayed
- **THEN** there is no blank context block on the legacy page and the short explanation, if supplied, is fully visible when space allows
- **AND** a page that fits has neither the cue nor a redundant tab stop on its body

#### Scenario: Reach the explanation and controls in a compact fallback
- **WHEN** the dock cannot display the fixed controls and the question uses a compact or overlay fallback
- **THEN** the sticky header stays visible and the explanation, question, and footer actions remain reachable in one native scrolling region below that header
- **AND** there is no separate context scroller or normal-dock cue

### Requirement: Model guidance asks for explanatory question context

The `decision_request` tool description SHALL instruct the agent to provide self-contained context in each page's context field, explaining what is being decided, why the answer matters, and the relevant constraints or trade-offs while keeping the question itself direct. Context SHALL remain optional in the tool schema and in runtime validation so existing callers and stored pages without context continue to work.

#### Scenario: The tool definition explains what belongs in context
- **WHEN** an agent receives the tool definition
- **THEN** its guidance directs the agent to put the explanation in each page's context instead of lengthening the question itself or relying on another page

#### Scenario: An older caller omits context
- **WHEN** the tool receives an otherwise valid question page with no context
- **THEN** the page is accepted without requiring a replacement value

## MODIFIED Requirements

### Requirement: Fixed question panel above the composer

Each active question round SHALL be presented in its own panel docked directly above the message composer, in the host input-dock strip, and that panel SHALL remain in place while the conversation transcript scrolls. The panel SHALL show a header bar with the round title, a progress indicator, and a collapse toggle, and SHALL follow the stack rule defined by Question rounds stack above the composer, which expands the oldest unresolved round and presents a round that arrives while another round is unresolved collapsed.

In its normal presentation the panel SHALL grow with its content up to the height its composer seat can spare inside the conversation's scrolling body, so the panel, the message composer, and every other entry waiting in the same seat fit inside that body together. The bound SHALL be measured from the conversation rather than from the browser window, so an embedded conversation and a growing draft both reduce it. The panel SHALL NOT grow past the conversation's chat scrollport, so the conversation header and its tab row stay uncovered, and it SHALL NOT reserve transcript height: it may cover the chat, and collapsing it from its header SHALL reveal the conversation again. While the bound can hold the panel's fixed controls, the header bar and the footer actions SHALL stay outside the panel's scrolling body, and the body's content SHALL scroll only when it exceeds the height the seat can spare. When several strips wait in the same seat, the available height SHALL be shared by need: each strip takes up to its own content, the leftover goes to the other strips, and a proportional split applies only when their needs together exceed the space. In the fallbacks below that guarantee is replaced by reachability. When the seat can keep the panel's header bar and a usable window below it but not the panel's fixed controls, the panel SHALL stay in the composer seat with its header bar as its entry point, outside one native scrolling region below it, and that region SHALL scroll so its navigation, submit, and dismiss actions remain reachable. The header bar SHALL NOT scroll with that region. When the seat cannot keep a usable window below the header bar, the panel SHALL be presented above the conversation with the same header-outside-the-scroller shape, with the header bar remaining visible outside the one scrolling region below it; that region SHALL scroll so the answer content and the actions remain reachable, and the composer SHALL be reachable again once the panel is collapsed. When the visible conversation is too shallow to present two usable panels, each waiting panel SHALL be presented as a compact launcher in one bounded list above the conversation, and only one SHALL be open at a time, opening the launcher the person chooses. The list SHALL stay inside the visible conversation and SHALL scroll when the launchers are taller than it, opening with the open launcher's panel in view, so every launcher stays reachable in a stack of any size. A launcher's header SHALL report whether its body is visible, moving focus alone SHALL NOT open it, and activating a launcher SHALL select and open it in one action, even one the person had collapsed before, without changing the disclosure state the person chose outside the launcher presentation. Only the disclosure button SHALL be treated as an activation: every other control that stays visible on an inactive launcher, such as the countdown cancel action, SHALL keep working. Reopening the conversation SHALL open a visible launcher again instead of remembering a closed one, and leaving the launcher presentation SHALL restore that disclosure state. A short window SHALL therefore never hide a control permanently: it decides only whether that control is visible at once or reachable by scrolling the panel.

The answer-file controls SHALL stay reachable at every height. In the normal presentation the attach action and the footer actions stay outside the panel's scrolling body, and a list of attached files scrolls inside a bounded row of its own instead of growing the footer until the actions are clipped. In the fallbacks every action remains reachable: the header bar keeps the entry point, and the one scrolling region below it holds the body, the file row, and the footer so all of them can be brought into view.

#### Scenario: Answer while the conversation scrolls

- **WHEN** an unanswered round is displayed and the user scrolls the transcript
- **THEN** the panel remains docked above the composer showing the active slide

#### Scenario: Collapse to the bar

- **WHEN** the user activates the collapse toggle
- **THEN** the panel body is hidden and only the header bar remains above the composer

#### Scenario: Expanded by default

- **WHEN** a new unanswered round appears while no other round is unresolved
- **THEN** the panel body is shown without an additional action

#### Scenario: Bound the panel in a short window

- **WHEN** the conversation is shorter than the round's content in the normal presentation
- **THEN** the panel's height stays within the height the seat can spare
- **AND** the header bar, the progress indicator, and the collapse toggle remain visible
- **AND** the panel's actions remain visible outside the body
- **AND** in the compact fallbacks the header bar remains visible and the actions remain reachable in the one scrolling region below it, without being continuously visible

#### Scenario: Scroll the body instead of growing the panel

- **WHEN** the round's content exceeds the height the seat can spare in the normal presentation
- **THEN** the panel does not grow past that height
- **AND** the body scrolls inside the panel

#### Scenario: Keep the actions reachable when the controls cannot fit

- **WHEN** the seat can keep the panels' header bars and a usable window below them, but not the panels' fixed controls
- **THEN** each panel stays in the composer seat with its header bar above the composer
- **AND** the header bar stays outside the panel's one scrolling region
- **AND** that region scrolls so its navigation, submit, and dismiss actions remain reachable

#### Scenario: Choose the compact fallback by the window it leaves

- **WHEN** the seat cannot keep the panel's content and one of its actions reachable together
- **THEN** the panel stays in the composer seat while the seat can keep a usable window below its header bar
- **AND** the panel is presented above the conversation when the seat cannot keep that usable window
- **AND** in either case the header bar remains visible and the actions remain reachable by scrolling the one region below it

#### Scenario: Grow with the content on a large conversation

- **WHEN** the round's content is taller than a fixed short cap but shorter than the height the seat can spare in the normal presentation
- **THEN** the panel grows to the content
- **AND** the body does not scroll
- **AND** the conversation header and its tab row stay uncovered

#### Scenario: Never cover the header and the tab row

- **WHEN** the panel grows with its content in the normal presentation
- **THEN** its top stays at or below the top of the conversation's chat scrollport
- **AND** the conversation header and its tab row remain visible and reachable

#### Scenario: Share the seat by need

- **WHEN** in the normal presentation two panels wait in the same seat and one of them has shorter content
- **THEN** each panel receives up to what its content needs
- **AND** the leftover height goes to the other panel

#### Scenario: Present the panel above the conversation when the seat cannot hold it

- **WHEN** the seat cannot keep a usable window below the header bar
- **THEN** the panel is presented above the conversation
- **AND** the header bar remains visible outside the one scrolling region below it
- **AND** the answer content and the actions remain reachable by scrolling that region
- **AND** collapsing the panel leaves the composer reachable again

#### Scenario: Keep the footer actions reachable with many answer files

- **WHEN** the round carries more answer files than fit in one row at a short height
- **THEN** the list of files scrolls inside its own bounded region
- **AND** the attach, navigation, dismiss, and submit actions remain reachable outside it
- **AND** in the compact fallbacks the file row and those actions share the one scrolling region below the visible header bar
