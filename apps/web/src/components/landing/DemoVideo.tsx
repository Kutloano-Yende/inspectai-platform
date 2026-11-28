import { Reveal } from "./Reveal";
import styles from "./DemoVideo.module.css";

export function DemoVideo() {
  return (
    <section id="demo" className={styles.section} aria-labelledby="demo-heading">
      <div className={styles.container}>
        <Reveal className={styles.header}>
          <span className={styles.eyebrow}>
            <span aria-hidden="true" />
            SEE IT IN ACTION
          </span>
          <h2 id="demo-heading">A real inspection, start to finish.</h2>
          <p>
            No mockups — a tenant capturing evidence on their own phone, and a landlord reviewing the
            findings and generating the report. This is InspectAI running.
          </p>
        </Reveal>

        <Reveal delayMs={120} className={styles.frame}>
          <video
            className={styles.video}
            controls
            preload="metadata"
            poster="/videos/full-demo-poster.jpg"
            playsInline
          >
            <source src="/videos/full-demo.mp4" type="video/mp4" />
          </video>
        </Reveal>
      </div>
    </section>
  );
}
