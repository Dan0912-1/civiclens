import { Link } from 'react-router-dom'
import styles from './ClassroomIntro.module.css'

// The signed-out /classroom page (TeacherDashboard.jsx): what a teacher gets,
// then how a student joins. Signed-in teachers and students who joined with a
// code see their classes instead.
//
// Every line here describes something the app does today. Check it against
// CreateClassroomModal, AssignBillModal, ClassroomDetail and
// api/googleClassroom.js before changing a claim.
const FOR_TEACHERS = [
  {
    term: 'Create a class',
    detail: 'Sign in, name the class, and share its join code. You can ask students for their name when they join.',
  },
  {
    term: 'Assign bills',
    detail: 'Pick bills for your students to read. Each class lists its assignments.',
  },
  {
    term: 'See completion',
    detail: 'See which students have completed each assignment and roughly how long each student spent reading a bill.',
  },
  {
    term: 'Google Classroom',
    detail: 'Optionally connect Google Classroom to post assigned bills as graded assignments and send grades back.',
  },
]

export default function ClassroomIntro({ onSignIn }) {
  return (
    <>
      <header className={styles.header}>
        <h1>Classrooms</h1>
        <button type="button" className={`${styles.btn} ${styles.primary}`} onClick={onSignIn}>
          Sign in to create a class
        </button>
      </header>

      <p className={styles.lead}>
        CapitolKey is free for classrooms. Teachers assign real bills from Congress
        and state legislatures, and students read them in plain language.
      </p>

      <div className={styles.columns}>
        <section className={styles.section} aria-labelledby="for-teachers">
          <h2 id="for-teachers">For teachers</h2>
          <dl className={styles.list}>
            {FOR_TEACHERS.map(({ term, detail }) => (
              <div key={term} className={styles.row}>
                <dt>{term}</dt>
                <dd>{detail}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className={styles.section} aria-labelledby="for-students">
          <h2 id="for-students">For students</h2>
          <p>
            Enter the 6-character code your teacher gave you to see the bills
            assigned to your class. No account needed.
          </p>
          <Link className={`${styles.btn} ${styles.secondary}`} to="/classroom/join">
            Join with code
          </Link>
        </section>
      </div>

      <p className={styles.footnote}>
        CapitolKey can be used in class by teachers and students aged 13 and
        older. <Link to="/privacy">Privacy Policy</Link>
      </p>
    </>
  )
}
