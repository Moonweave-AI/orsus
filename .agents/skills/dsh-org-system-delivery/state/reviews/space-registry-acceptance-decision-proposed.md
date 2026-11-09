# Space Registry acceptance decision ID

The Registry coverage run for the approved two-branch cleanup recorded zero hits for the null decision ID rejection in `commitAcceptance`. Ordinary acceptance uses the required run ID. The revalidation entry point requires a string rule ID. Its production caller reads a persisted rule ID validated as a string.

The owner approved having the two typed callers supply the decision ID to the private commit method. Ordinary acceptance keeps its run ID and revalidation keeps its rule ID. Public signatures, validation, persisted keys and the 100% coverage gate stay in force. Verify both forms through ordinary acceptance and retained native revalidation.
