# Writing an Askr skill

Edit `skills/askr-<topic>/SKILL.md` by hand. Give the skill a description
that names the task and the symptom a reader would recognize. Someone who
installed only this skill should be able to follow it.

Use **Bad** and **Good** to teach one decision. Keep the task, inputs and
desired outcome the same. Show where a plausible implementation fails,
then make the smallest change that fixes it.

## Bad

A project list saves the selected row number. Select Birch, then sort by
name. Cedar moves into Birch's old position and appears selected.

## Good

Save Birch's project ID when the user selects it. Use that same ID for
the row key and the selection check. Sort again and verify that Birch
stays selected even though it moved.

For a code example, use the public Askr imports and show where the code
runs. A working component makes the lifetime of a state cell obvious.
For a design decision, a short interaction like the one above can be enough.

Read the pair again after editing. Can a reader explain the failure,
apply the fix, and tell whether it worked? Cut any instructions that
repeat the example without helping them answer those questions.
