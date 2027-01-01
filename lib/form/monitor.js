/* monitor: the form of /monitor. */
import { Form } from '../form.js';
import { parseMonitor } from '../planner/agent-options.js';
import { MONITOR } from '../commands/spec/monitor.js';

export class MonitorForm extends Form {
  constructor() {
    super({
      ...MONITOR,
      colors: { line: '#34d399', back: '#0f2a20' },
    });
  }

  faults(p, line) {
    const { errors } = parseMonitor(line.slice(this.command.length).trim());

    return errors.length ? { '': errors.join('; ') } : {};
  }
}

export const monitorForm = new MonitorForm();
