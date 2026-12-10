---
name: visual-design
description: Give a website, landing page, marketing page, docs site or app shell a deliberate visual identity when no design system decides it for you, or when asked to make something look less generic or less AI-made. Commit to a direction drawn from the subject, choose type, colour and layout to match, then inspect the rendered page. Not for flow, hierarchy or copy problems (use product-design), and not for projects whose existing design system already answers the question.
---

# Decide what it looks like before you build it

A page looks machine-made when nobody chose anything. Every default is
reasonable alone; together they produce the same page as everyone else's.
Your job is to make choices that could only belong to this subject, and to be
able to say why for each one.

If the project already has a style guide, tokens or component library, use it
and stop here. This skill fills a gap; it does not replace a system. For what
goes on the page and in what order, use product-design first. Looks cannot
rescue a page that does not know what it is for.

## Write the direction first

Before any markup or styles, write a direction of five or six lines and show
it to the user. For anything larger than a single page, wait for a reaction.

- **Subject and audience.** What this is, who arrives, and what they already
  trust. A tool for engineers, a bakery and a law firm should not share a look.
- **A source outside the web.** One or two concrete references from the
  subject's own world: a printed manual, a shipping label, a field guide, a
  terminal, a record sleeve, a transit map, a lab notebook. Name what you are
  borrowing from each: its proportions, its type, its colour, its density.
- **Three adjectives, and their opposites.** "Dry, dense, exact; not friendly,
  airy or playful." The opposites are what stop drift back to the default.
- **The one memorable thing.** A single element a visitor would describe to
  someone else. Everything else on the page stays quiet so this can be loud.
- **What you are refusing.** Name the two or three defaults this page would
  fall into if nobody intervened, taken from the list below.

If you cannot fill this in, you do not know the subject well enough yet. Read
the product, its readme and its own words before choosing a font.

## Make each choice on purpose

**Type.** Type carries most of the identity, so spend most of the effort here.
Choose a face because of what it says about the subject, and check its licence
and how it will be loaded. One family used with conviction across a real range
of sizes and weights usually beats a display and body pairing. Set a scale
with a few sizes that differ clearly, not many that differ slightly. Give body
text a measure of roughly 60 to 75 characters and line height to suit the
face. Fix the details that reveal care: real quotation marks and dashes,
tabular figures in tables, no orphaned single words in headings, no fake bold
or italic.

**Colour.** Start from the source, not from a palette generator. Pick a
background that is not pure white or pure black unless that is the point, one
text colour, and one accent used sparingly enough to mean something. Add
further colours only when the content has categories that need telling apart.
Check contrast for text and controls, and design light and dark together if
both will exist, so that neither is an inversion of the other.

**Layout.** Choose a grid and then decide where to break it. Let the content
set the shape: a tool people install wants its command near the top; a
directory wants a dense list, not a gallery of cards. Use space unevenly, tight
within a group and generous between groups, so that structure is visible
without boxes. Align to a few shared edges. Decide what the page does at a
narrow width as a design question, not a fallback.

**Surfaces and detail.** Borders, shadows, radii and backgrounds are all ways
to separate things; pick one or two and apply them consistently. A rule or a
change of background usually does more than a card. Match corner radius to the
tone: sharp reads as exact, soft as friendly, and a mixture as undecided.

**Imagery and icons.** Show the real thing: actual output, an actual
screenshot, the actual file. If there is nothing real to show, use type and
layout and leave the space empty. Icons need one source and one weight, and
only where they speed up recognition.

**Motion.** Use it to explain a change of state or not at all. Honour the
reduced-motion setting.

**Words.** Write like the subject's best plain-spoken expert. State what it is
and what it does in the first line a visitor reads. Cut any sentence that
would fit equally well on a competitor's page.

## The defaults to refuse

None of these is forbidden. Each is a sign that nothing was chosen, so use one
only when you can give the reason this subject calls for it.

- A centred headline, a subtitle, two buttons, then three or six cards with an
  icon, a title and a sentence each.
- Purple-to-blue or pink-to-orange gradients, gradient text, glowing blobs or
  a mesh behind the headline.
- Frosted-glass panels, and soft shadows under every box.
- Everything in a rounded card; cards inside cards.
- Emoji as icons, or a sparkle to mean anything clever.
- The font that the framework shipped with, at the sizes it shipped with.
- A dark page with a neon accent, chosen because it looks technical.
- A pill-shaped label above the headline announcing something.
- Invented numbers, logos, testimonials or star ratings.
- Headlines built from "supercharge", "seamless", "effortless", "unleash",
  "reimagined" or "the future of".
- Sections that fade and slide in as you scroll.
- The same padding around everything, and every section the same height.
- A footer of four link columns with nothing behind the links.

## Look at it

Render the page and look at it at a phone width and a wide desktop width
before calling it finished. Reading the markup is not looking. Then check:

- **Squint.** With the page blurred, is there one clear focal point and a
  visible order, or an even grey texture?
- **Swap.** Replace the name and logo with a competitor's. If the page still
  fits, it has no identity yet; go back to the direction.
- **Direction.** Does it match the adjectives and avoid their opposites? Is
  the one memorable thing actually the most noticeable thing?
- **Real content.** Use the longest real title, the emptiest real state and
  real data. Placeholder text hides most layout problems.
- **Basics.** Text contrast, visible keyboard focus, tap targets, no sideways
  scroll on a phone, fonts that load without the layout jumping.

Fix what you find, then report honestly: show the screenshots, say which
choices you made and why, and say what you did not check. If you could not
render the page, say so instead of describing how it looks.
