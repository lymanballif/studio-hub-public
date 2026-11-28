import type { StudioState } from "../shared/types.js";

/** Older handoffs recorded the production hours only in the generated staffing reminder. */
export function restoreUnstaffedProposalHours(state: StudioState) {
  const offers = new Map(
    state.offers
      .filter((offer) => offer.proposalSource)
      .map((offer) => [offer.id, offer.proposalSource!]),
  );
  const projects = new Map(
    state.projects
      .filter((project) => project.offerId && offers.has(project.offerId))
      .map((project) => [project.id, project]),
  );
  if (!projects.size) return;
  const deliverables = new Map(
    state.deliverables.map((phase) => [phase.id, phase]),
  );
  for (const task of state.assignments) {
    if (
      task.unstaffedProposalHours !== undefined ||
      task.estimatedHours !== 0 ||
      task.remainingHours !== 0 ||
      task.abandoned ||
      task.status === "Done"
    )
      continue;
    const project = projects.get(task.projectId),
      deliverable = deliverables.get(task.deliverableId);
    if (
      !project ||
      !deliverable ||
      deliverable.projectId !== project.id ||
      project.deliveryOwnerId !== task.makerId
    )
      continue;
    const phases = offers.get(project.offerId!)!.phases;
    const access =
      /^(.+) is planned for ([\d.]+)h as (.+), weeks (\d+) to (\d+)\. Review their project access, then assign the work\.$/s.exec(
        task.description,
      );
    const unfilled =
      /^([\d.]+)h planned for (.+), weeks (\d+) to (\d+)\. Choose who does it, then assign the work\.$/s.exec(
        task.description,
      );
    if (!access && !unfilled) continue;
    const [hours, role, firstWeek, lastWeek] = access
      ? access.slice(2)
      : unfilled!.slice(1);
    const phase = phases.find(
      (item) =>
        item.name === deliverable.title &&
        item.startWeek + 1 === Number(firstWeek) &&
        item.endWeek === Number(lastWeek),
    );
    if (!phase) continue;
    const title = access
      ? `Give ${access[1]} access for ${phase.name}`
      : `Staff ${role} for ${phase.name}`;
    if (
      task.title === title.slice(0, 200) &&
      Number.isFinite(Number(hours)) &&
      Number(hours) > 0
    )
      task.unstaffedProposalHours = Number(hours);
  }
}
