# Privacy and data handling

This page is for districts reviewing Textwin (for example under FERPA, COPPA or
a state student-privacy law). Textwin is software you run yourself; whoever runs
it is responsible for the server and its backups.

## Data inventory

| Data                                                   | Why                                                           | Stored how                                          | Kept for                                               |
| ------------------------------------------------------ | ------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------ |
| LMS user ID (`sub`)                                    | To know whose work is whose and tell the LMS it was turned in | Plain (it is an opaque code from the LMS)           | With the work                                          |
| LMS course and assignment IDs, assignment title        | To keep each assignment's work apart                          | Plain                                               | Until the assignment has no work and is past retention |
| Text the student typed, and text read from their files | To compare and to show the teacher                            | AES-256-GCM                                         | Retention period                                       |
| Link the student gave                                  | To spot shared links                                          | AES-256-GCM (plus a keyed hash)                     | Retention period                                       |
| File names and files                                   | So the teacher can open the original                          | AES-256-GCM (turn off with `KEEP_FILES=false`)      | Retention period                                       |
| Fingerprints                                           | To find shared passages                                       | Keyed hashes (HMAC) of five-word runs               | Retention period                                       |
| Teacher's starter text                                 | To leave it out of matches                                    | Keyed hashes only; the text is not kept             | With the assignment                                    |
| Launch sessions                                        | To keep a page open                                           | Hash of a random token, the user's role and LMS IDs | Hours; deleted hourly                                  |
| Audit log                                              | Accountability                                                | Actions and counts; no work, no names               | Not deleted automatically                              |

**Not stored:** names, emails, photos, or any other profile data. The LMS sends
a name in the launch; Textwin ignores it. The teacher's report asks the LMS's
class list service (LTI Names and Role Provisioning) for names each time it is
opened and keeps them in memory for at most ten minutes.

**Not shared:** Textwin makes no calls except to the registered LMS. Work is
never compared across assignments, schools or districts, and never added to a
shared database.

## Retention and deletion

- Each registered LMS has a retention period (default 365 days). Every hour,
  work older than that is deleted.
- A teacher can delete all work on one of their assignments.
- An admin can delete everything one person turned in through one LMS.
- Removing an LMS from the admin page deletes all work turned in through it.

## Settings to review

- In Canvas, the provided configuration uses the privacy level `name_only`
  (names, no emails) so teachers see names in the report. Choose `anonymous`
  if you prefer; teachers then see codes like "Student 3F9A2".
- In Moodle, share the launcher's name with the tool only if you want names in
  the report, and never share email.
