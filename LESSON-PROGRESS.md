# Lesson progress

- **Step:** 04, Adding Authorization (`step-04-auth`)
- **Last finished:** instruction 4: Better Auth works on this computer (sign-up, sign-in, company choice, consent, tokens), 40 tests pass, and its 16 tables exist locally and in the online `learn-mcp-step-04-auth`; not committed or deployed
- **Next:** decide on Dynamic Client Registration (on now, as the README asks), then instruction 5, protect `/mcp` (it still asks nobody to sign in)
- **Step 04 choices:** anyone with the link may sign up, with a limit on repeated tries (Sobia: new customers connect easily); no email invitations until the server can check emails, so we add one test worker ourselves (Sobia: good for safety)
- **Step 04 plan, told to Sobia:** a personal company's creator is `admin`, others are `member`; email service later; test the free plan first and show options before anything costs money.
- **My decisions:** saved in Sobia's own words in step 03's `NOTES.md`
- **Good to know:** test in the Claude app, because the web browser is probably signed in to another Claude account
- **Ideas to check again:** a safety sign (annotation) never changes what the tool does; send structured content for programs and a short text for people; write a rule in one place only (one schema); return what the user needs for the next step and leave out what could cause harm; shared data goes in KV, not in the server's memory; a tool also brings the note back, and a resource is what a person attaches; only a person can start a prompt; a resource can't change anything; tool or resource? ask who puts it in the chat; the tag belongs to the request, not to the note; the company comes from the token, never from what someone types (needed the answer explained); step 03's missed practice questions are not discussed yet (5 of 15 right on the first try); an unchecked email proves nothing about who a person is (needed the answer explained)
