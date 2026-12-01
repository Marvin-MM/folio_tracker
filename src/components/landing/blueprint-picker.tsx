import { BookOpen, Code2, Dumbbell, Hammer, Utensils } from "lucide-react";
import s from "./landing.module.css";

const examples = [
  {
    name: "Study",
    icon: BookOpen,
    steps: "Choose a topic · Recall from memory · Review gaps",
  },
  {
    name: "Tech",
    icon: Code2,
    steps: "Review changes · Run checks · Tag the release",
  },
  {
    name: "Cooking",
    icon: Utensils,
    steps: "Prepare ingredients · Follow the recipe · Serve",
  },
  {
    name: "Fitness",
    icon: Dumbbell,
    steps: "Warm up · Work through sets · Cool down",
  },
  {
    name: "DIY",
    icon: Hammer,
    steps: "Measure twice · Cut the pieces · Check the fit",
  },
];

export function BlueprintPicker() {
  return (
    <fieldset className={s.picker}>
      <legend className="sr-only">Preview a blueprint category</legend>
      <div className={s.domainList}>
        {examples.map(({ name, icon: Icon, steps }, index) => (
          <div key={name} className={s.domainChoice}>
            <input
              id={`domain-${index}`}
              type="radio"
              name="folio-blueprint-category"
              defaultChecked={index === 0}
              aria-labelledby={`domain-label-${index}`}
              aria-describedby={`domain-steps-${index}`}
            />
            <label htmlFor={`domain-${index}`} id={`domain-label-${index}`}>
              <span className={s.domainPill} aria-hidden="true">
                {name}
              </span>
              <span className={s.domainIcon}>
                <Icon size={18} aria-hidden="true" />
              </span>
              <span className={s.domainText}>{name}</span>
            </label>
            <p className={s.domainSteps} id={`domain-steps-${index}`}>
              {steps}
            </p>
          </div>
        ))}
      </div>
    </fieldset>
  );
}
