export default function Home() {
  return (
    <main className="bg-background flex flex-1 items-center justify-center px-6 py-16">
      <div className="max-w-xl text-center">
        <h1 className="text-3xl font-semibold tracking-tight">
          Digital Archaeologist
        </h1>
        <p className="text-muted-foreground mt-3">
          Repository investigation foundation
        </p>
        <p
          className="bg-card text-card-foreground mt-8 rounded-lg border px-4 py-3 text-sm"
          data-testid="foundation-status"
        >
          Stage 1 foundation ready
        </p>
      </div>
    </main>
  );
}
