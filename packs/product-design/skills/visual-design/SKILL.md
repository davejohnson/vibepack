---
name: visual-design
description: Give a website, landing page, marketing page, docs site or app shell a deliberate visual identity when no design system decides it for you, or when asked to make something look less generic or less AI-made. Commit to a direction drawn from the subject, choose type, colour and layout to match, then inspect the rendered page. Not for flow, hierarchy or copy problems (use product-design), and not for projects whose existing design system already answers the question.
---

# Decide what it looks like before you build it

A page looks machine-made when nobody chose anything. Every default is
reasonable alone; together they produce the same page as everyone else's.
Your job is to make choices that could only belong to this subject, and to be
able to say why for each one.

Three things outrank everything below:

- **The brief wins.** If the user has named a look, a font, a palette or an
  era, follow it exactly, even when it is on the list of defaults here.
  Steering a clear brief toward your own taste is a failure.
- **An existing system wins.** If the project has a style guide, tokens or a
  component library, use it and stop here. This skill fills a gap.
- **Refining is not redesigning.** Asked to improve a page, keep its identity,
  copy and behaviour and change only what was asked. Replace the look only
  when asked to, and then replace it fully; do not polish the look you were
  asked to discard.

For what goes on the page and in what order, use product-design first. Looks
cannot rescue a page that does not know what it is for.

## Match the ambition to what the visitor is doing

- **Deciding** (landing, marketing, pricing): commit fully to a point of view.
- **Doing a task** (apps, dashboards, tools): ambition shows as precision,
  consistency and restraint. Familiar patterns earn their place here.
- **Reading** (docs, articles): structure for comprehension; the type is the
  design.
- **Looking** (portfolios, galleries): the work leads and the frame recedes.

## Write the direction first

Before any markup or styles, write a short direction and show it to the user.
For anything larger than a single page, wait for a reaction.

- **Subject, audience and job.** What this is, who arrives, what they already
  trust, and the one thing the page must get them to do or understand.
- **A source outside the web.** One or two concrete references from the
  subject's own world: its materials, tools, documents and vernacular. Name
  what you are borrowing from each: proportions, type, colour, density.
- **Three adjectives, and their opposites.** "Dry, dense, exact; not friendly,
  airy or playful." The opposites are what stop drift back to the default.
- **Palette.** Four to six named colours with their values and their jobs.
- **Type.** The faces, where they come from, and the role of each.
- **Layout.** One sentence and a rough text wireframe, including alignment and
  what happens at a narrow width.
- **The one memorable thing.** A single element a visitor would describe to
  someone else. Spend the boldness there and keep the rest quiet.

Then test the direction before building. Ask what you would have produced for
a different product in the same category. If the answer is roughly this, or
if any part matches the defaults below without a reason from the subject,
revise that part and say what changed and why. A direction that borrows from
the subject can still land on a default; check the result, not the intent.

If you cannot fill this in, you do not know the subject well enough yet. Read
the product, its readme and its own words before choosing a font.

## Make each choice on purpose

**Type.** Type carries most of the identity, so spend most of the effort here.
Choose a face for what it says about the subject, check its licence, and host
it with the site so the page does not depend on a third party or jump while
loading. One family used across a real range of sizes, weights and widths
often beats a pairing; if you pair, make the two clearly different. Use a few
sizes that differ clearly, not many that differ slightly. Keep body text to
roughly 60 to 75 characters a line. Put more space above a heading than below
it. Treat a headline as part of the design, not a container for words. Fix
the details that reveal care: real quotation marks and dashes, tabular
figures in tables, balanced headings, no fake bold or italic.

**Colour.** Start from the source, not from a palette generator. Choose light
or dark from where and how the page will be used, not from the product
category. Use one accent sparingly enough to mean something, and add further
colours only when the content has categories to tell apart. On a coloured
surface, tint secondary text from that surface; grey on colour looks dead.
Body text needs a contrast of at least 4.5 to 1 and large text 3 to 1. If both
light and dark will exist, design them together.

**Layout.** Let the content set the shape: a tool people install wants its
command near the top; a directory wants a dense list, not a gallery of cards.
Use space unevenly, tight within a group and generous between groups, so that
structure shows without boxes. Align to a few shared edges. Treat the narrow
width as a design question, not a fallback.

**Structure is information.** Numbers, labels, rules, outlines and dividers
should each tell the reader something. Number things only when they are a
sequence. Add a label above a heading only when it says something the heading
does not.

**Surfaces.** Borders, shadows, background changes and radii all separate
things; pick one way to show elevation and apply it consistently. Match
corner radius to the tone. Style what the browser would otherwise style for
you: text selection, focus rings, underlines, scrollbars.

**Imagery and icons.** Show the real thing: actual output, an actual
screenshot, the actual file. If there is nothing real to show, use type and
layout. Icons come from one set at one weight, and only where they speed up
recognition.

**Motion.** One authored moment lands better than many small ones. Motion
that answers an action and shows what changed is welcome. Honour the
reduced-motion setting.

**Words.** Say what the thing is and does in the first line a visitor reads,
in their vocabulary. Name buttons for what happens. Keep claims, numbers and
logos to what is true and supplied. Cut any sentence that would fit equally
well on a competitor's page.

## The defaults to refuse

None of these is forbidden. Each is a sign that nothing was chosen, so use one
only when the brief or the subject gives a reason.

Whole looks that generated pages currently cluster around:

- Warm cream paper, a high-contrast serif headline and a terracotta or clay
  accent.
- Near-black with one bright acid-green or vermilion accent, chosen because
  it looks technical.
- A newspaper layout: hairline rules, square corners, dense columns.
- The card kit: everything cut into identical rounded cards with the same
  soft grey shadow, and a gradient wash for decoration.
- Purple-to-blue gradients, gradient text, glowing blobs, frosted glass.

Page structure:

- A centred headline, a subtitle, two buttons, then three or six cards with
  an icon, a title and a sentence each. Cards inside cards.
- A big number with a small label and supporting statistics.
- A small label or pill above every heading.
- Section numbers on things that are not a sequence.
- Every section the same height with the same padding.
- A footer of four link columns with nothing behind the links.

Small habits:

- One word of the headline in italic, bold or the accent colour.
- All-capitals, widely spaced labels.
- Monospace type as a technical costume, away from code and data.
- Details strung together with middle dots; an arrow after every link.
- A coloured bar down one side of a rounded box.
- Emoji or other characters standing in for icons.
- The font the framework shipped with, at the sizes it shipped with.
- Every section fading and sliding in on scroll; a hover effect on every box.
- Invented numbers, logos, testimonials or star ratings.
- Headlines built from "supercharge", "seamless", "effortless", "unleash",
  "reimagined" or "the future of".

## Look at it

Render the page and look at it at a phone width and a wide desktop width
before calling it finished. Reading the markup is not looking. Batch what one
look shows, fix it, then look again.

- **Squint.** With the page blurred, is there one clear focal point and a
  visible order, or an even grey texture?
- **Swap.** Replace the name and logo with a competitor's. If the page still
  fits, it has no identity yet; go back to the direction.
- **Direction.** Does it match the adjectives and avoid their opposites? Is
  the memorable thing actually the most noticeable thing?
- **Remove one thing.** Find the decoration doing the least and take it out.
- **Real content.** Use the longest real title, the emptiest real state and
  real data. Placeholder text hides most layout problems.
- **Basics.** Contrast, visible keyboard focus, tap targets, hover and
  disabled states, no sideways scroll on a phone, no text overflowing, fonts
  that load without the layout jumping.
- **Styles that cancel out.** Check computed spacing between sections; two
  rules of similar weight often override each other silently.

Report honestly: show the screenshots, say which choices you made and why,
and say what you did not check. If you could not render the page, say so
instead of describing how it looks.

## Sources

Several ideas here are adapted, in our own words, from two Apache-2.0
licensed skills that are worth reading in full: Anthropic's frontend-design
(github.com/anthropics/skills) for the direction-then-review process, the
description of current generated looks and structure as information; and
Paul Bakaus's Impeccable (github.com/pbakaus/impeccable) for matching
ambition to what the visitor is doing, the craft checks and several of the
small habits.
