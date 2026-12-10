/**
 * Takes screenshots of Textwin running inside the sample LMS.
 * Needs Playwright, installed separately (it is not a dependency).
 * Usage: pnpm --filter @textwin/server exec tsx test/support/screenshots.ts <output folder>
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { makeDocx, makePdf } from './documents';
import { ADMIN_PASSWORD, launch, startHarness } from './setup';

const out = process.argv[2] ?? 'screenshots';
mkdirSync(out, { recursive: true });

const people = [
  { sub: 'teacher-1', name: 'Ms. Rivera', role: 'teacher' as const },
  { sub: 's-avery', name: 'Avery Brooks', role: 'student' as const },
  { sub: 's-jordan', name: 'Jordan Lee', role: 'student' as const },
  { sub: 's-sam', name: 'Sam Patel', role: 'student' as const },
  { sub: 's-riley', name: 'Riley Chen', role: 'student' as const },
  { sub: 's-casey', name: 'Casey Morgan', role: 'student' as const },
  { sub: 's-dana', name: 'Dana Okafor', role: 'student' as const },
  { sub: 's-elliot', name: 'Elliot Nguyen', role: 'student' as const },
];

const A =
  'Photosynthesis is how plants turn sunlight into food. In the chloroplasts, chlorophyll absorbs light energy and uses it to split water molecules, which releases oxygen into the air. The energy is stored in ATP and NADPH. During the Calvin cycle, the plant uses that stored energy to fix carbon dioxide from the air into glucose. Plants use the glucose for energy right away or store it as starch for later. Without photosynthesis there would be almost no oxygen in the atmosphere and no food for animals.';
const B =
  'Photosynthesis is how plants turn sunlight into food. In the chloroplasts, chlorophyll absorbs light energy and uses it to split water molecules, which releases oxygen into the air. The energy is stored in ATP and NADPH. During the Calvin cycle, the plant uses this energy to fix carbon dioxide into glucose. Plants use the glucose right away or store it as starch. That is why photosynthesis matters for every living thing on Earth.';
const C =
  'When I think about photosynthesis I picture a leaf as a tiny factory. Light hits the leaf and the green pigment catches it. In the chloroplasts, chlorophyll absorbs light energy and uses it to split water molecules, which releases oxygen into the air. My grandmother grows tomatoes and she always says they need full sun, and now I understand why: more light means more sugar for the plant to grow fruit.';
const D =
  'Plants make their own food through photosynthesis. They take in carbon dioxide through small openings in their leaves called stomata and water through their roots. Sunlight provides the energy to combine these into sugar, and oxygen is given off as a waste product that we breathe.';
const E =
  'Our experiment with spinach leaf disks showed photosynthesis happening. The disks sank in the baking soda water and then floated as they made oxygen under the lamp. The disks under the brightest light floated first, which supports our hypothesis that more light speeds up photosynthesis.';

async function main() {
  const h = await startHarness(
    { TIMEZONE: 'America/New_York' },
    { port: 4310, lmsPort: 4311, people },
  );
  const turnIn = async (
    sub: string,
    fields: Record<string, string>,
    files: { name: string; data: Buffer; type: string }[] = [],
  ) => {
    const r = await launch(h, { user: people.find((p) => p.sub === sub)!, type: 'resource' });
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    for (const f of files) form.append('files', new Blob([f.data], { type: f.type }), f.name);
    await fetch(`${r.location}submit`, { method: 'POST', body: form, redirect: 'manual' });
  };
  const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  await turnIn('s-avery', {}, [
    { name: 'Photosynthesis essay - Avery.docx', data: makeDocx(A.split('. ')), type: docx },
  ]);
  await turnIn('s-jordan', {}, [
    {
      name: 'photosynthesis.pdf',
      data: makePdf(B.match(/.{1,90}(\s|$)/g)!),
      type: 'application/pdf',
    },
  ]);
  await turnIn('s-sam', { text: C });
  await turnIn('s-riley', { text: D, link: 'https://docs.example.com/document/d/1xYz/edit' });
  await turnIn('s-casey', { text: E, link: 'https://docs.example.com/document/d/1xYz/edit' });
  await turnIn('s-dana', {
    text: E.replace('Our experiment', 'In class our experiment').replace(
      'our hypothesis',
      'my hypothesis',
    ),
  });

  const browser = await chromium.launch();
  const desk = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    deviceScaleFactor: 2,
  });
  const page = await desk.newPage();
  const shot = async (name: string, full = false) => {
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, name), fullPage: full });
    console.log('saved', name);
  };
  const open = async (q: Record<string, string>) => {
    await page.goto(`${h.lms.url}/open?${new URLSearchParams(q)}`);
    await page.frameLocator('iframe').locator('main').waitFor();
  };
  const frame = () => page.frameLocator('iframe');

  // Teacher adds Textwin to an assignment (deep linking).
  await open({ as: 'teacher-1', type: 'deeplink' });
  await shot('01-teacher-adds-textwin.png');
  await frame().locator('#title').fill('Photosynthesis essay');
  await frame().locator('button[type=submit]').click();
  await frame().locator('text=Added to your course').waitFor();
  await shot('02-added-to-course.png');

  // A student turns work in.
  await open({ as: 's-elliot' });
  await shot('03-student-submit.png');
  await frame()
    .locator('#text')
    .fill(
      D.replace('Plants make', 'Green plants make').replace('we breathe', 'all animals breathe'),
    );
  await frame().locator('button[type=submit]').click();
  await frame().locator('.alert.ok').waitFor();
  await shot('04-student-turned-in.png');

  // The teacher's report.
  await open({ as: 'teacher-1' });
  await shot('05-teacher-report.png');
  await page.goto(page.frames()[1]!.url());
  await shot('06-teacher-report-full.png', true);
  await page.locator('a', { hasText: 'Compare' }).nth(1).click();
  await page.locator('mark').first().waitFor();
  await shot('07-compare-copied.png', true);
  await page.goBack();
  await page.locator('a', { hasText: 'Compare' }).nth(4).click();
  await shot('08-compare-pasted-paragraph.png', true);
  await page.goBack();
  await page.locator('a', { hasText: 'Riley Chen' }).click();
  await shot('09-student-work-teacher-view.png', true);
  await page.goBack();
  await page.locator('summary', { hasText: 'Leave out starter text' }).click();
  await shot('10-leave-out-starter-text.png', true);

  // Opened from the gradebook for one student.
  await open({ as: 'teacher-1', for: 's-sam' });
  await shot('11-opened-from-gradebook.png');

  // Admin.
  await page.goto(`${h.tool}/admin/login`);
  await shot('12-admin-sign-in.png');
  await page.fill('#password', ADMIN_PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForURL(/\/admin$/);
  await shot('13-admin.png', true);
  await page.goto(`${h.tool}/admin/registrations/new`);
  await shot('14-admin-add-lms.png', true);
  await page.goto(`${h.tool}/`);
  await shot('15-home.png');
  await page.goto(`${h.tool}/privacy`);
  await shot('16-privacy.png', true);

  // Phone.
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
  });
  const p2 = await phone.newPage();
  const lr = await launch(h, { user: people[1]!, type: 'resource' });
  await p2.goto(lr.location!);
  await p2.screenshot({ path: join(out, '17-student-phone.png'), fullPage: true });
  const tr = await launch(h, { user: people[0]!, type: 'resource' });
  await p2.goto(tr.location!);
  await p2.screenshot({ path: join(out, '18-teacher-report-phone.png'), fullPage: true });
  console.log('saved phone shots');

  await browser.close();
  await h.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
