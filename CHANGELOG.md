# Changelog

Versions follow `major.minor.patch`: **minor** for new features, **patch** for fixes. Keep
`apps/mobile/app.config.ts` (`version`), every `package.json`, and `API_VERSION` in
`apps/api/src/version.ts` on the same number. Android build numbers (versionCode) increase
automatically with every EAS build.

## 1.7.0
- Connect your AI: Claude or ChatGPT can add assignments, exams, marks and lecture notes, and mark
  assignments done. It's off until you turn on "Let … add things" for that AI in Settings → Connect
  your AI, and the AI shows you each change and asks before saving it

## 1.6.1
- Drive notes: tapping "Make a notes folder in Drive" right after opening a course no longer asks
  Google for Drive again when Duely already has it

## 1.6.0
- Connect your AI (Settings → AI): students add Duely to Claude or ChatGPT as a custom connector
  with one address, sign in to Duely, and allow it. The AI can then answer from their schedule,
  courses, assignments, exams, marks, transcript, lecture notes and attendance. It can only read
- Settings shows the AI apps that are connected, with Disconnect (stops them right away)
- Web and Mac app: alerts and "are you sure" questions for Drive notes and Disconnect now show in
  the browser

## 1.5.1
- Web and Mac app: allowing Google Drive for course notes no longer switches your file storage to
  Drive (only Settings → Storage does)

## 1.5.0
- Notes in Google Drive: each course gets its own folder, Duely › semester › course, made the first
  time you open "Make a notes folder in Drive" on the course's page. Renamed courses rename their
  folder
- Lectures: "Save notes to Drive" (lecture → More) saves the notes as a Google Doc in the course
  folder, and updates the same doc next time. Settings → Files → "Lecture notes in Drive" does it by
  itself whenever you close a lecture
- Files you attach with Drive storage go into their course's folder instead of the flat Duely folder
- Duely still only sees the files it makes in Drive (no new Google permission)

## 1.4.0
- Grades: each course's mark is built from parts (AUCA by default: midterm 30, CAT 30, final exam
  40, shown out of 20). Add marks out of any total; Duely shows the mark so far, the course mark,
  and what you still need on the parts left to reach your aim
- Courses get credits, Major / General / Elective, an optional official mark (from the transcript,
  wins over the worked-out one), and "Retake of" (a passed retake replaces the first try)
- Grades screen (Courses → Grades and transcript; G on a computer): semester, overall and major
  averages, credit-weighted; your aim from Settings
- Transcript of every semester, and a bulletin per semester with each course's parts; save either
  as a PDF on the web and Mac app
- Grading rules: scale, pass mark, aim and parts, for all courses or one course. Each part adds up
  its marks (bigger tests count more) or averages them (each quiz counts the same)
- Today: a "semester so far" card once marks are in: the semester average so far on a ring with
  your aim marked, how much of the semester's marks are in, and a bar per course

## 1.3.0
- Notifications open the right screen, also when the app was closed: "Add" on "New assignment
  from …?" opens Quick add for that course, "Log today's lecture" opens the lecture for that class
- "No" / "Later" (and the new "Missed it" / "Cancelled" on lecture reminders) work with the app
  closed and clear the notification
- Lectures: classes to log are tappable rows; swipe one to mark it missed or cancelled
- Attendance history per course (Lectures → Attendance, or a course's page): past classes count
  as attended unless marked missed or cancelled; tap a class to change it
- Settings → Find calendar events: checks the Duely and class calendars for new exams, study time,
  deadlines and classes, and asks what each one is before adding it

- Exams live under Assignments behind a header switch (Assignments | Exams)
- Communities tab (replaces Exams) with a Communities | Colleagues switch; Colleagues lists people
  you share a community with
- Usernames (Settings → Profile), shown to colleagues and community members
- Notifications and an unread badge for new community posts (checked after syncs and in the
  background); Settings → Communities to turn notifications off
- Community auto-save: members opt in, creators mark posts "Save for members"

## 1.1.0
- Lectures tab with a block editor (headings, lists, checklists, quotes, relook-later points),
  photos, files and voice notes; log / recap reminders
- Course communities (QR / link invites, shared feed, save to my Duely)
- Course class times (in Duely or Google Calendar too), semester dates, delete empty semesters
- Swipeable calendar weeks and month picker; share an assignment/exam/lecture with a friend
- In-app update check against GitHub builds

## 1.0.0
- First release (SPEC §14)
