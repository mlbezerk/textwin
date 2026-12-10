import { html, page } from './html';

export function errorPage(title: string, message: string): string {
  return page(
    { title, framed: true },
    html`<div class="card">
      <h1>${title}</h1>
      <p>${message}</p>
    </div>`,
  );
}

const header = html`<header class="top">
  <a href="/" class="brand">Textwin</a>
  <nav><a href="/privacy">Privacy</a><a href="/admin">Admin</a></nav>
</header>`;

export function landingPage(): string {
  return page(
    { title: 'A free similarity check for any LMS', header },
    html`<section class="hero">
        <h1>A free, private similarity check for any LMS</h1>
        <p class="lead">
          Textwin plugs into Canvas, Schoology, Moodle or Blackboard with LTI 1.3. Teachers see
          which students turned in shared passages, identical files or the same link, within one
          assignment.
        </p>
      </section>
      <section class="grid">
        <div class="card">
          <h2>Private by design</h2>
          <p>
            Work is compared only with the same assignment, on this server. Nothing is sent to an
            outside service, and Textwin keeps no student names or emails.
          </p>
        </div>
        <div class="card">
          <h2>A reason to look, not a verdict</h2>
          <p>
            Matches are highlighted side by side so the teacher can judge. Starter text and handouts
            can be left out.
          </p>
        </div>
        <div class="card">
          <h2>Free and open source</h2>
          <p>Apache 2.0. Run it yourself with one container and Postgres.</p>
        </div>
      </section>`,
  );
}

export function privacyPage(retention: string): string {
  return page(
    { title: 'Privacy', header },
    html`<article class="prose">
      <h1>What Textwin keeps, and why</h1>
      <p>
        Textwin checks whether work turned in for one assignment shares passages, files or links
        with other work turned in for <strong>the same assignment</strong>. It is run by your school
        or district, on their own server.
      </p>
      <h2>What is kept</h2>
      <ul>
        <li>The ID your LMS uses for you (a code, not your name or email).</li>
        <li>What you turn in: the text, any link, and your files, all encrypted.</li>
        <li>
          Fingerprints of the text: scrambled codes, made with a secret key, used to find shared
          passages.
        </li>
      </ul>
      <h2>What is not kept</h2>
      <ul>
        <li>
          Your name or email. Your teacher's view shows names from the LMS class list at the moment
          they look, and Textwin doesn't save them.
        </li>
        <li>
          Anything from other schools or the internet. Your work is never added to a shared
          database, and is never sent to an outside company.
        </li>
      </ul>
      <h2>How long</h2>
      <p>${retention}</p>
      <h2>Who sees it</h2>
      <p>
        Only teachers of your course, inside your LMS. A match is a reason for your teacher to look
        closer, never a verdict by itself.
      </p>
    </article>`,
  );
}
