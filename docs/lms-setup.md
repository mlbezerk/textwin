# Setting Textwin up in your LMS

You need an admin account in your LMS and Textwin's admin page (`/admin`). The
admin page lists Textwin's own addresses under **Details for your LMS**:

| Textwin detail                       | Address                             |
| ------------------------------------ | ----------------------------------- |
| Login (OIDC initiation) URL          | `https://<your Textwin>/lti/login`  |
| Launch / redirect URL                | `https://<your Textwin>/lti/launch` |
| Deep linking (content selection) URL | `https://<your Textwin>/lti/launch` |
| Public key set (JWKS) URL            | `https://<your Textwin>/lti/jwks`   |

Textwin asks the LMS for three LTI Advantage services: deep linking (teachers
add it to an assignment), Assignment and Grade Services (to mark work as turned
in) and Names and Role Provisioning (to show names in the teacher's report).

The setup has two halves: register Textwin **in the LMS**, then add the LMS
**in Textwin** (Admin → Add an LMS) with the values the LMS gives you.

> **Finding the deployment ID.** If you can't find it, leave a placeholder,
> launch Textwin once from a course: the error page shows the deployment ID
> the LMS sent. Add that to the LMS's entry in Textwin.

These steps follow each LMS's documentation at the time of writing; Textwin has
been tested against a simulated LMS, not yet against each of these products.
Menus move, so trust what your LMS shows over this page.

## Canvas

1. **Admin → Developer Keys → + Developer Key → + LTI Key.**
2. Under **Method**, choose **Enter URL** and give
   `https://<your Textwin>/lti/canvas.json` (or **Paste JSON** and paste what
   that address shows). It sets the addresses, the services, and the
   _Assignment Selection_ and _Link Selection_ placements, with privacy level
   `name_only` (names, no emails).
3. **Save**, then switch the key **ON**. Copy the **Client ID** (the number in
   the Details column).
4. **Admin → Settings → Apps → View App Configurations → + App →
   By Client ID**, paste the Client ID, **Install**. Then open the app's gear
   menu → **Deployment Id** and copy it.
5. In Textwin, **Add an LMS**:
   - Issuer: `https://canvas.instructure.com` (Instructure-hosted Canvas;
     `https://canvas.beta.instructure.com` for beta,
     `https://canvas.test.instructure.com` for test)
   - Client ID and deployment ID from steps 3 and 4
   - OIDC authentication URL: `https://sso.canvaslms.com/api/lti/authorize_redirect`
   - Access token URL: `https://sso.canvaslms.com/login/oauth2/token`
   - JWKS URL: `https://sso.canvaslms.com/api/lti/security/jwks`
   - Your LMS's web address: the address people use, such as
     `https://yourdistrict.instructure.com`

Teachers then create an assignment with **Submission type: External Tool →
Find → Textwin**. In SpeedGrader, each student's submission opens their work
in Textwin.

## Moodle

1. **Site administration → Plugins → Activity modules → External tool →
   Manage tools → configure a tool manually.**
2. Tool URL: the launch URL. LTI version: **LTI 1.3**. Public key type:
   **Keyset URL**, with Textwin's JWKS URL. Initiate login URL: the login URL.
   Redirection URI(s): the launch URL.
3. Tick **Supports Deep Linking (Content-Item Message)**; Content Selection
   URL: the launch URL.
4. Services: **IMS LTI Assignment and Grade Services** → _Use this service for
   grade sync and column management_; **IMS LTI Names and Role Provisioning** →
   _Use this service to retrieve members' information as per privacy settings_.
5. Privacy: share the launcher's name **Always** (for names in the report),
   email **Never**.
6. Save, then click the tool's **View configuration details** icon. In
   Textwin, **Add an LMS** with: Platform ID (issuer), Client ID, Deployment
   ID, Authentication request URL, Access token URL and Public keyset URL as
   shown, and your Moodle's address as the LMS web address.

## Schoology

1. As a Schoology admin: **App Center → My Developer Apps → Add App**, type
   **LTI 1.3 App**.
2. Tick Deep Linking, Assignment and Grade Services, and Names and Roles. Give
   Textwin's addresses: JWKS URL, Domain/URL = the launch URL, Public key type
   = Keyset URL, OIDC Login Init URL = the login URL, Redirect URL = the launch
   URL. Submit.
3. **Install LTI 1.3 App** for your organization and choose the courses.
   Under the app's **Options → API Info**, copy the **Client ID**.
4. In Textwin, **Add an LMS**:
   - Issuer: `https://schoology.schoology.com`
   - OIDC authentication URL: `https://lti-service.svc.schoology.com/lti-service/authorize-redirect`
   - Access token URL: `https://lti-service.svc.schoology.com/lti-service/access-token`
   - JWKS URL: `https://lti-service.svc.schoology.com/lti-service/.well-known/jwks`
   - Your LMS's web address: your Schoology address, such as `https://yourdistrict.schoology.com`
   - Deployment ID: see the note at the top of this page.

## Blackboard Learn

Blackboard tools are registered once in the Anthology (Blackboard) Developer
Portal, then added by each institution.

1. In the **Developer Portal**, register an LTI 1.3 application with
   Textwin's domain, login URL, redirect (launch) URL and JWKS URL. It gives an
   **Application ID** (the client ID) and lists Blackboard's endpoints.
2. In Learn: **Administrator Panel → LTI Tool Providers → Register LTI 1.3/
   Advantage Tool**, enter the Application ID. Note the **Deployment ID**.
   Allow sending the user's name (for names in the report), not email; allow
   grade service access and membership service access.
3. In Textwin, **Add an LMS**:
   - Issuer: `https://blackboard.com`
   - OIDC authentication URL: `https://developer.blackboard.com/api/v1/gateway/oidcauth`
   - Access token URL: `https://developer.blackboard.com/api/v1/gateway/oauth2/jwttoken`
   - JWKS URL: `https://developer.blackboard.com/api/v1/management/applications/<Application ID>/jwks.json`
   - Your LMS's web address: your Learn address.
     Use the endpoints the Developer Portal shows if they differ.

## Checking it works

Launch Textwin as a teacher from a course. If something is wrong, the page
says what: an unknown LMS, an unregistered deployment, or a launch that could
not be verified (usually the wrong JWKS URL or client ID).
