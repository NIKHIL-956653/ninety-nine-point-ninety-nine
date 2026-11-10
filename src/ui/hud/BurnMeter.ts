import type { Simulation } from '../../engine/index';
import { Sparkline } from './Sparkline';

/** The burn meter (blueprint 2.6): what the board costs right now, the bill so far, and the budget line. Amber at 80% of budget, red above it. */
export class BurnMeter {
  readonly element: HTMLElement;
  private readonly chart: Sparkline;
  private bill = 0;
  private runRate = 0;

  constructor(private readonly budget: number, private readonly colour: string) {
    this.chart = new Sparkline({
      title: 'Burn',
      limit: budget,
      format: () => `$${this.runRate.toFixed(0)}/mo now · bill $${this.bill.toFixed(0)} of $${budget}`,
    });
    this.element = this.chart.element;
    this.element.classList.add('burn');
  }

  bind(sim: Simulation): void {
    this.chart.bind([{ series: sim.telemetry.hud.burn, colour: this.colour }]);
  }

  update(sim: Simulation): void {
    this.bill = sim.cost.bill;
    // Before Start Traffic the board has a price but no bill yet: show what it would run at.
    this.runRate = sim.tick === 0 ? [...sim.topology.nodes.values()].reduce((sum, node) => sum + node.monthlyCost, 0) : sim.cost.runRate;
    const share = this.bill / this.budget;
    this.element.classList.toggle('warn', share >= 0.8 && share <= 1);
    this.chart.alarm = share > 1;
    this.chart.draw();
  }
}
