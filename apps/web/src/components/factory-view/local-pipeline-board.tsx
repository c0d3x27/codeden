import { cardNumber, type ViewCard, type ViewPipeline } from "./stages";

export function LocalPipelineBoard({
  pipeline,
  onOpen,
}: {
  pipeline: ViewPipeline;
  onOpen: (card: ViewCard) => void;
}) {
  const lanes = [
    { label: "Intake", cards: pipeline.stages.intake },
    { label: "Building", cards: pipeline.stages.building },
    { label: "Review and checks", cards: pipeline.stages.reviewing },
    { label: "Ready to merge", cards: pipeline.stages.merge },
    { label: "Merged today", cards: pipeline.stages.merged },
    { label: "Needs you", cards: pipeline.needsYou },
  ];
  return (
    <section
      className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6"
      aria-label="Local factory pipeline"
    >
      {lanes.map(({ label, cards }) => (
        <div key={label} className="min-w-0 space-y-2 rounded-lg border border-border p-3">
          <h2 className="font-medium">
            {label} · {cards.length}
          </h2>
          {cards.map((card) => (
            <button
              key={card.item.id}
              type="button"
              className="block w-full rounded-md bg-muted/40 p-2 text-left text-sm hover:bg-muted"
              onClick={() => onOpen(card)}
            >
              <span className="block text-xs text-muted-foreground">{cardNumber(card.item)}</span>
              <span className="block break-words font-medium">{card.item.title}</span>
              <span className="block break-words text-xs text-muted-foreground">
                {card.activity}
              </span>
            </button>
          ))}
        </div>
      ))}
    </section>
  );
}
