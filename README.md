# Textwin

A free, open-source, privacy-first similarity check that plugs into Canvas,
Schoology, Moodle or Blackboard as an **LTI 1.3** tool.

Teachers add Textwin to an assignment. Students turn their work in through it,
inside the LMS. Teachers see which submissions share passages of text,
identical files, identical answers or the same link, and can compare any two
side by side with the shared passages highlighted.

- **Compares within one assignment only.** Never against other schools, never
  against a shared database, never sent to an outside service.
- **No names or emails stored.** Textwin keeps the LMS's opaque user ID. Names
  in the teacher's report come from the LMS class list at the moment the teacher
  looks, and are not saved.
- **Encrypted.** Student text, links, file names and files are encrypted at
  rest. Fingerprints are keyed hashes that can't be checked against guessed text
  without the server's secret.
- **Deleted on schedule.** Each LMS has a retention period (one year by
  default); teachers can delete an assignment's work and admins can delete one
  person's work on request.
- **A reason to look, not a verdict.** Starter text and handouts can be left
  out; text most of the class shares is left out automatically.

Licensed under the Apache License, Version 2.0.

## How it works

|               |                                                                                                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Teacher       | Adds "Textwin" when creating an assignment (LTI deep linking). Opens the assignment to see the report.                                                                        |
| Student       | Opens the assignment, uploads files (PDF, Word, PowerPoint, OpenDocument, RTF, text), types or pastes text, or gives a link.                                                  |
| LMS gradebook | Textwin marks the work as turned in (LTI Assignment and Grade Services). The teacher grades in the LMS as usual. In Canvas, SpeedGrader opens that student's work in Textwin. |
| Report        | Every pair of students whose latest work shares at least 15% of its text, an identical file, identical text or the same link.                                                 |

Text is split into runs of five words; each run is hashed with a secret key.
Two submissions match where they share runs. See
[packages/engine](packages/engine/src/fingerprint.ts).

## Run it

One container plus Postgres 16 or newer.

```sh
docker build -t textwin .
docker run -p 3000:3000 \
  -e DATABASE_URL=postgres://... \
  -e TEXTWIN_SECRET="$(openssl rand -base64 48)" \
  -e ADMIN_PASSWORD='a long admin password' \
  -e PUBLIC_URL=https://textwin.example.org \
  textwin
```

Then open `/admin`, and follow [docs/lms-setup.md](docs/lms-setup.md) for
your LMS. All settings are in [.env.example](.env.example). For Railway, see
[docs/deploy-railway.md](docs/deploy-railway.md).

**Keep `TEXTWIN_SECRET` safe and don't change it.** Stored work is encrypted
with keys made from it.

## Documentation

- [Setting Textwin up in your LMS](docs/lms-setup.md)
- [Privacy and data handling](docs/privacy.md), for district privacy reviews
- [Deploying on Railway](docs/deploy-railway.md)
- [Development](docs/development.md)
- [Security policy](SECURITY.md)

## Status

Early. The LTI flow is tested end to end against a simulated LMS in the test
suite; it has not yet been tried with a real Canvas, Schoology, Moodle or
Blackboard site. Writing history (watching how a piece of writing was typed) is
planned as a second, optional feature.
