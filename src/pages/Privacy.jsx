import styles from './Privacy.module.css'
import Icon from '../components/ui/Icon.jsx'
import { ASK_PRIVACY } from '../lib/askCopy'

export default function Privacy() {
  return (
    <main className={styles.page}>
      <div className={styles.container}>

        <div className={styles.hero}>
          <h1>Privacy Policy</h1>
          <p>Last updated: January 2, 2027</p>
        </div>

        <div className={styles.section}>
          <h2>What we collect</h2>
          <p>
            When you set up a profile, CapitolKey collects your U.S. state, your age,
            whether you are working, your family situation, and the topics you care
            about, plus any sub-topics, field of work or interest, and anything else
            you choose to type in the optional “Anything else relevant?” box. If
            you enter a ZIP code to find your U.S. representative, we send it to our
            server for the lookup and keep it with your profile in your browser tab;
            if you have an account and your profile is saved again from that tab, the
            ZIP is saved with it. If you create an account, we store your email
            address, used for sign-in and optional notifications, and your name if
            your sign-in provider shares it. If you join a classroom without an
            account, we store any name you enter and a random ID so your teacher can
            see your progress. If you send a message through the Contact page, we
            save your message and its type, plus your name and email if you give
            them, and send a copy to our team.
          </p>
          <p>
            When you interact with bills (viewing details, saving, or expanding
            cards), we record those interactions to improve your recommendations.
            On mobile, we store a device token for push notifications if you
            grant permission.
          </p>
          {/* Shared with the /ask page (src/lib/askCopy.js). */}
          <p>{ASK_PRIVACY}</p>
        </div>

        <div className={styles.section}>
          <h2>How we use your data</h2>
          <p>
            Your profile information is used solely to personalize legislation
            explanations to your situation. Interaction data helps us surface
            more relevant bills over time. We never use your data for
            advertising, profiling, or any purpose unrelated to the core
            CapitolKey experience.
          </p>
        </div>

        <div className={styles.section}>
          <h2>What we share</h2>
          <p>
            We do not sell, rent, or share your personal information with any
            third party for marketing or advertising purposes. Your profile data,
            and any questions you ask about a bill, are sent to our AI providers
            (Groq and Anthropic) solely to generate bill explanations and answer
            your questions. Your data is anonymized before processing. No name,
            email, or account ID is included. Our hosting, analytics,
            error-monitoring and other service providers, listed below, also
            receive limited data. Aside from the AI providers and the services
            listed below, no other third party receives your data.
          </p>
        </div>

        <div className={styles.section}>
          <h2>Third-party services</h2>
          <p>
            CapitolKey uses the following third-party services to operate:
          </p>
          <ul style={{ color: 'var(--text-secondary)', lineHeight: 1.75, paddingLeft: '1.25rem', marginTop: '0.5rem' }}>
            <li><strong>Supabase</strong>: authentication, database, and user data storage (hosted on AWS)</li>
            <li><strong>Groq (GPT-OSS-120B)</strong>: primary AI provider for personalized bill explanations and answers to questions about bills (anonymized profile data and your questions only)</li>
            <li><strong>Anthropic Claude AI</strong>: backup AI provider for bill explanations and answers</li>
            <li><strong>LegiScan</strong>: provides federal and state legislation data</li>
            <li><strong>Google OAuth / Apple Sign-In</strong>: optional account authentication</li>
            <li><strong>Google Classroom API</strong>: optional; lets teachers assign bills and send grades back (see "Google Classroom integration" below)</li>
            <li><strong>Firebase Cloud Messaging</strong>: push notifications on mobile (if enabled)</li>
            <li><strong>Resend</strong>: email notifications (if enabled), and delivery of Contact page messages to our team</li>
            <li><strong>PostHog</strong>: product analytics on the website (which features get used, where people drop off). Receives anonymous usage events and, for signed-in users, a random account identifier. It never receives your name, email, or onboarding profile, and session recording is disabled.</li>
            <li><strong>Cloudflare</strong>: network security and caching for the website, plus Cloudflare Web Analytics, which counts page views without cookies and without identifying you</li>
            <li><strong>Google Analytics</strong>: visit statistics on the capitolkey.org website (not in the mobile apps). Receives page views, including page addresses (which can contain your search words), and browser and device information, and uses cookies to recognize returning browsers. We do not send it your name, email, account ID, or profile.</li>
            <li><strong>Sentry</strong>: error and performance monitoring for the website, mobile apps, and our server. Receives details about errors and a sample of performance timings, which can include the page or request involved and browser or device information. Session replay is turned off, and we do not attach your name, email, or account ID.</li>
            <li><strong>Vercel</strong>: hosts the website, and provides Vercel Web Analytics and Speed Insights, which measure page views and page loading speed</li>
            <li><strong>Railway</strong>: hosts our server, which processes the requests the app sends</li>
          </ul>
          <p>
            Google Analytics and PostHog do not start if your browser sends a
            Global Privacy Control or Do Not Track signal, or after someone on
            the device enters an age under 13. We do not send either of them
            classroom join codes.
          </p>
          <p>
            These services may process limited data as necessary to provide their
            functionality. Each operates under its own privacy policy.
          </p>
        </div>

        <div className={styles.section}>
          <h2>School and Classroom Use</h2>
          <p>
            CapitolKey can be used in classroom settings by teachers and students
            aged 13 and older. When CapitolKey is used in a school context, the
            school or district may have additional obligations under the Family
            Educational Rights and Privacy Act (FERPA). Schools are responsible
            for ensuring their use of CapitolKey complies with applicable FERPA
            requirements.
          </p>
          <p>
            Teachers who create classrooms on CapitolKey can see which of their
            students have completed each assignment and roughly how long each
            student spent reading a bill. Teachers cannot see individual student
            profiles (state, age, interests, career) or the personalized bill
            explanations shown to each student.
          </p>
          <p>
            Classroom data, including assignments and completion records, is
            deleted when a classroom is archived by the teacher and permanently
            removed from our systems within 30 days of archival.
          </p>
          <p>
            Schools may request data deletion for all students in their
            classrooms by contacting us at{' '}
            <a href="mailto:capitolkeyapp@gmail.com" style={{ color: 'var(--amber)' }}>
              capitolkeyapp@gmail.com
            </a>.
          </p>

          <h3 style={{ marginTop: 'var(--space-5)', marginBottom: 'var(--space-3)', fontSize: 'var(--text-md)', color: 'var(--navy)' }}>Parental Notice</h3>
          <div className={styles.neutralBox}>
            <Icon name="info" size={24} className={styles.neutralIcon} />
            <p>
              If you are under 18 and using CapitolKey through a school, your
              parent or guardian should be aware that your anonymized profile
              data (state, age, interests, and your other profile answers), and
              any questions you ask about a bill, are processed by AI to
              generate bill explanations and answers. No account information is
              shared with AI providers, and we ask students to leave personal
              details like names and schools out of their questions.
            </p>
          </div>
        </div>

        <div className={styles.section}>
          <h2>Google Classroom integration</h2>
          <p>
            Teachers can optionally connect their Google account to assign
            CapitolKey bills as Google Classroom coursework and have completion
            grades sent back to Google Classroom. This is used only when a teacher
            chooses to connect.
          </p>
          <p>
            When a teacher connects, CapitolKey requests permission to view their
            Google Classroom classes, create coursework in classes they teach, and
            read and write grades on that coursework. We store an encrypted Google
            refresh token so grades can post back when the teacher is not actively
            using the app. We do not store the contents of your Google Classroom,
            your roster, or your students' work. We read a student's submission
            only to write back the grade for a CapitolKey assignment.
          </p>
          <p>
            When a student opens a CapitolKey assignment from Google Classroom and
            signs in with Google, we use their Google email address only to match
            their submission in the assigned course so the grade posts to the
            correct student.
          </p>
          <p>
            A teacher can disconnect Google Classroom at any time from the
            Classrooms page, which revokes our access and deletes the stored token.
            Coursework already created in Google Classroom stays in Google
            Classroom and is managed there.
          </p>
          <p>
            CapitolKey's use and transfer of information received from Google APIs
            adheres to the{' '}
            <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--amber)' }}>
              Google API Services User Data Policy
            </a>, including the Limited Use requirements. We do not use Google
            Classroom data for advertising, do not sell it, and do not transfer or
            use it to build advertising profiles.
          </p>
        </div>

        <div className={styles.section}>
          <h2>Data storage and security</h2>
          <p>
            Account data is stored securely in Supabase (hosted on AWS) with
            strict security policies ensuring users can only access their own
            data. Without an account, your profile is stored locally in your
            browser's session storage and is not saved on our servers as a profile.
            Your anonymized profile (state, age, interests, and your other profile
            answers) is sent to our backend and AI providers when we generate a
            personalized bill explanation, but it is not saved to a user account. We
            keep generated explanations for up to 30 days so they can be reused,
            stored with the age or age range and the topic interests they were
            written for, not with your name, email, or account.
          </p>
          <p>
            We use industry-standard security measures including HTTPS encryption,
            secure authentication tokens, and rate limiting to protect your data.
            However, no method of electronic transmission or storage is 100%
            secure, and we cannot guarantee absolute security.
          </p>
        </div>

        <div className={styles.section}>
          <h2>Data retention</h2>
          <p>
            We retain your account data for as long as your account is active. If
            you request account deletion, we will remove your personal data within
            30 days. Anonymized, aggregated data (such as total interaction counts)
            may be retained for service improvement purposes.
          </p>
          <p>
            If you use CapitolKey without an account, your profile is kept in
            your browser's session storage and is automatically cleared when you
            close the browser tab. The anonymized profile sent with each request
            and any questions you ask are not saved to an account. Our AI
            providers may keep them in their normal request logs, subject to
            their own retention policies, and generated explanations are kept
            for up to 30 days as described above.
          </p>
          <p>
            Answers you flag in Ask CapitolKey are deleted automatically one
            year after you flag them.
          </p>
        </div>

        <div className={styles.section}>
          <h2>Your rights and choices</h2>
          <p>
            You can use CapitolKey without creating an account. If you do create
            one, you have the right to:
          </p>
          <ul style={{ color: 'var(--text-secondary)', lineHeight: 1.75, paddingLeft: '1.25rem', marginTop: '0.5rem' }}>
            <li><strong>Access</strong>: request a copy of your stored data</li>
            <li><strong>Correction</strong>: update your profile information at any time</li>
            <li><strong>Deletion</strong>: request complete removal of your account and data</li>
            <li><strong>Opt out</strong>: disable email and push notifications at any time</li>
          </ul>
          <p>
            To exercise any of these rights, contact us at the email below.
          </p>
        </div>

        <div className={styles.section}>
          <h2>Children's privacy (COPPA compliance)</h2>
          <div className={styles.neutralBox}>
            <Icon name="info" size={24} className={styles.neutralIcon} />
            <p>
              CapitolKey is intended for users aged 13 and older. We do not
              knowingly collect, use, or disclose personal information from
              children under the age of 13, in compliance with the Children's
              Online Privacy Protection Act (COPPA). If you are under 13, please
              do not use CapitolKey or provide any personal information.
            </p>
          </div>
          <p>
            If we learn that we have inadvertently collected personal information
            from a child under 13, we will take steps to delete that information
            as promptly as possible. If you believe a child under 13 has provided
            us with personal information, please contact us immediately at the
            email below.
          </p>
        </div>

        <div className={styles.section}>
          <h2>California residents (CCPA)</h2>
          <p>
            If you are a California resident, you have additional rights under the
            California Consumer Privacy Act (CCPA), including the right to know
            what personal information we collect, the right to delete your data,
            and the right to opt out of the sale of your data. We do not sell
            personal information. To exercise your CCPA rights, contact us at the
            email below.
          </p>
        </div>

        <div className={styles.section}>
          <h2>Changes to this policy</h2>
          <p>
            We may update this Privacy Policy from time to time. If we make
            material changes, we will notify users through the app or by email (if
            you have an account). Continued use of CapitolKey after changes
            constitutes acceptance of the updated policy. We encourage you to
            review this page periodically.
          </p>
        </div>

        <div className={styles.section}>
          <h2>Contact</h2>
          <p>
            For questions about this privacy policy, to request data deletion, or
            to exercise any of your privacy rights, email us at{' '}
            <a href="mailto:capitolkeyapp@gmail.com" style={{ color: 'var(--amber)' }}>
              capitolkeyapp@gmail.com
            </a>.
          </p>
        </div>

      </div>
    </main>
  )
}
