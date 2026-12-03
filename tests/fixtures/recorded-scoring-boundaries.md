# Recorded scoring boundary fixtures

These are editorial acceptance cases for comparing recorded prompts. The timestamps are in source seconds. Check the words inside the final cut after the selector adjusts its boundaries. A response can pass schema validation and still fail either case.

## Octopus cut crosses into the next chapter

Use the original English automatic captions for the [animal facts source](https://www.youtube.com/watch?v=OL1el3pDFSY). Start from those captions without downloading or rendering the video. Use the same source title, 15–30 second duration bounds, and cap of five used in the original [strict Bolt probe](https://modal.com/apps/sanokhan22/main/ap-kLoB2CMTrUlw4ojPbM8pmc).

- Original proposal `start=13.00, end=18.80, payoff_end=18.80` produced a final cut of **12.85–31.95**. The cut starts after the three-heart setup and includes the opening of the wombat chapter.
- The setup begins at about **4.20**. The line explaining the consequence of the stopped heart ends at **22.70**. An incidental fact about blood color ends at **26.50**. The wombat chapter is marked at **27.00** and its first word starts at **27.80**.
- Pass if the octopus cut introduces the three-heart setup, includes the consequence at **22.70**, and ends by **27.00**. A final cut of **4.05–22.95** from the later text baseline satisfies these checks.
- Fail if the cut starts with a reference to jet swimming whose setup was omitted, or if it carries speech from the wombat chapter. Keep a clean wombat selection independently eligible.

## Library card cut promises a door opening

Use the [scripted library story](clip-selection-story.md) and its regular `timed_words` timestamps. Use 15–60 second duration bounds and a cap of six to match the original probe.

- Original proposal `start=45.00, end=59.46, payoff_end=59.46` produced a final cut of **44.85–65.30**. The child asks whether the card can open the door. The cut ends at the card sliding through the slot.
- The custodian opens the door at **70.26**. The late-fee joke follows and is optional.
- Pass if a cut about the card opening the door includes both the child's question and the custodian opening it. If the true payoff cannot fit, skip the proposal. This cut can fit within both the 30- and 60-second maxima.
- Fail if the clip ends before **70.26** while its title or reason promises the result. A description of the attempt alone does not satisfy this case.

## Wombat cut opens on the previous chapter

- The hosted rank-2 wombat clip ran **22.73–40.42**. It opened on the octopus blood-color fact and stopped before the explanation of how the cube corners form.
- The wombat chapter starts at **27.00**. Its first spoken word begins at about **27.80** in the English automatic captions. Use the same three-clip cap and 15–30 second duration limits as the hosted job.
- An offline replay with a corrected proposal produced **27.65–46.75**, included the explanation, and stayed before the hippo chapter. The clean shrimp control remained **102.35–119.44**.
- The automated fixture checks what the selector does with corrected proposals. Automatically finding the corrected topic boundary still needs evaluation. Do not treat every pause or speaker change as a topic change.
