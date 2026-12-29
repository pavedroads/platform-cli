# Spec Delta

## Purpose
How a version reaches every customer, and comes back.

## ADDED Requirements

### Requirement: A merged change reaches staging by itself
Pave SHALL start each image built from `main` in development and, once it is healthy and answers, in staging. Then it asks our scanner to look. In both a job runs twice: the second run must change nothing.

#### Scenario: Ready before anybody asks
- **WHEN** Leila's change had 30 healthy minutes in staging, and the scanner says ready
- **THEN** the status says "v1.1.0 can go to production"

### Requirement: A promote checks, freezes and asks
`pave release promote` SHALL take the draft of the image in staging, and refuse (exit 6) without 30 healthy minutes there and `ready`, unless two people signed (`security-scanning/ready`), or when it calls an app or partner not open to it in production. Pave writes the ask's number into that draft, which freezes version, image and values, and asks for a yes with a request (`platform-deployments/change-by-request`). After a no the number comes out, and the draft goes on. The next release waits.

#### Scenario: Leila asks
- **WHEN** Leila types `pave release promote refunds`
- **THEN** they see "copies 2 to 3, REFUND_WINDOW_DAYS 90 to 120, read by Sofia, error budget 82% left", and Sofia and Yuki are asked

### Requirement: The tag stands on what was agreed
After the yes Pave SHALL publish the version (`company-specs/release`), a tool's once it is built (`platform-workflows/tool-release`). The tag SHALL stand on the commit that was agreed to and built, whatever the draft says.

#### Scenario: Something moves after the question
- **WHEN** Owen merges a `minor` while Sofia reads R-1077, and a thief points the draft to a branch
- **THEN** v1.1.0 is still what Sofia saw, and Owen's change waits for v1.2.0

### Requirement: Calls move in three steps, and back by themselves
Once its copies are ready, Pave SHALL send a version 10%, 50%, then all calls, each step after 10 minutes and 200 calls. With fewer calls it waits, `pave release status` says why, and after a day an approver is asked. If it does worse than the old version, or no figures come for 5 minutes, every call SHALL go back within 5 minutes. After 30 more healthy minutes it is Latest. A worker runs one new copy beside the old ones for 10 healthy minutes, and a first release stays closed as long.

#### Scenario: Worse than the old one
- **WHEN** at 10% the new version fails 6 of 150 calls, the old one 2 of 1,350
- **THEN** the old one gets every call back

#### Scenario: Slow, and slower than the old one
- **WHEN** v1.1.0 is late for 10 of its first 50 calls and v1.0.0 for 9 of 450, both with the goal of half a second
- **THEN** every call goes back to v1.0.0

#### Scenario: The bank is late for both
- **WHEN** a bank is late for 2 of 100 calls of both versions, and v1.1.0 meets 3 of them in its first 52 calls
- **THEN** v1.1.0 stays, because it takes at least 10 late answers and more than 1 in 10

#### Scenario: The figures stop
- **WHEN** no figures come for 5 minutes, and v1.1.0 has 50%
- **THEN** v1.0.0 gets every call, and v1.1.0 begins at 10% once there are figures. When it has fallen meanwhile and does not come up for ten minutes, its release ends, and a mended version can start

#### Scenario: Somebody watches
- **WHEN** v1.1.0 has 10 of 100 calls since 06:29, and Leila opens Releases or types `pave release status refunds`
- **THEN** they read "v1.1.0 gets 10 of 100 calls since 06:29. It failed 0 of 32 calls, and v1.0.0 0 of 320. 50 of 100 from 06:39 on at the earliest, if it does no worse than v1.0.0"

#### Scenario: Nothing is left behind
- **WHEN** v1.1.0 has taken the place of v1.0.0, or every call went back, and the second line gets no call any more
- **THEN** its programs stay for one more minute, its unused connections close, and only then they end. Their network rules stay until the last copy has ended. No alarm rings

#### Scenario: The old version falls as well
- **WHEN** every call went back to v1.0.0, and one of its programs falls after that, or does not come up for ten minutes
- **THEN** the release of v1.1.0 ends all the same, and a mended v1.2.0 can start

#### Scenario: The old version does not come up again
- **WHEN** the first line had v1.1.0 already, and v1.0.0 does not come up there while every call goes back
- **THEN** every page, the run record and the team's message say that v1.1.0 may still answer, and none says that all is well. Once a mended v1.2.0 has every call, nobody reads that any more

#### Scenario: Only the first line hangs
- **WHEN** Chloe goes back after the release has ended, and v1.0.0 has every call beside the old copies, which do not change to it
- **THEN** every call stays with v1.0.0 as long as one copy of each of its programs answers, also when another one finds no room for a day, or when two owners bring in v1.2.0 and ask for a fourth copy. After ten minutes the page says that no other version can start until the old copies change

#### Scenario: Nobody answers beside them either
- **WHEN** the same happens, and then one of the programs of v1.0.0 has not a single copy for ten minutes, or for one minute while a version of two owners waits
- **THEN** the page says at once that v1.0.0 is not healthy, the release ends with the words that v1.1.0 may still answer, and the next version can start

#### Scenario: Pave hears of it later
- **WHEN** v1.1.0 does worse while Pave is off, and two owners put v1.0.0 into Git before Pave is back
- **THEN** the record of v1.1.0 says what was measured and since when, and the team hears it

#### Scenario: The mend is quicker than Git
- **WHEN** v1.1.0 went back, and v1.2.0 is merged before Git names v1.0.0 again
- **THEN** v1.2.0 stays in Git and starts as soon as the way back has ended, and v1.1.0 does not start again

### Requirement: One person goes back, alone, at once
`pave release rollback` SHALL let one engineer or approver of the team, or whoever is on call, bring back one of the last two healthy versions. The calls move first, so it needs neither GitHub nor the approval machine. Only image, calls, uses, settings, secrets and schedule go back. The database stays, so a version must work with the tables of the next one. The older version is Latest again, and the page of the newer one says when, with the number, such as INC-209.

#### Scenario: 03:12
- **WHEN** refunds v1.2.0 fails 4 in 100 calls, and Chloe, on call, types `pave release rollback refunds --reason INC-209`
- **THEN** within 5 minutes every call is with v1.1.0 (R-1093)

#### Scenario: The doors do not follow
- **WHEN** Chloe goes back, and the doors follow only after 17 minutes
- **THEN** the record stays open, says so with the way by hand, and says that the calls went back once they did

#### Scenario: The emergency key, while Pave is off
- **WHEN** Chloe goes back with the emergency key, and then stops the app with it
- **THEN** Pave takes both over once it runs again, writes a record in their name for each, and no call goes to the version that they left

#### Scenario: Two owners were quicker
- **WHEN** v1.1.0 goes back while Pave is off, and two owners bring in v1.1.1 by hand
- **THEN** Pave leaves v1.1.1 in Git, and the record of v1.1.0 says that they brought it in

### Requirement: The README opens with who calls whom
The README SHALL open with a drawing of Pave's programs, the note in which they meet, and where a yes comes from. It SHALL have a box for every program that `main.ts` can start, and each box SHALL lead to its folder.

#### Scenario: A fifth program
- **WHEN** Mateo adds a program to `main.ts`, and leaves the drawing as it was
- **THEN** the test fails, and names the program

#### Scenario: A release stands still
- **WHEN** Elin opens the README for the first time, because the share of a release does not move
- **THEN** the drawing shows that the release controller writes `state`, and leads to `releases/`

### Requirement: A drawing shows every step of a release
Below "How a release moves" the README SHALL show each step of a release in production, and every way back. The drawing SHALL know every step that `releases/releases.ts` knows, and no other.

#### Scenario: A step at 25 of 100 calls
- **WHEN** somebody adds a step between 10 and 50, and leaves the drawing as it was
- **THEN** the test fails, and names the step
