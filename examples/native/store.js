// The example's data: a small field-service business's tasks and clients, in memory. A real app
// keeps them in a database (potomac-hq uses SQLite); the pages and forms don't change.
const today = new Date().toISOString().slice(0, 10);
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

export const clients = [
  { id: 'c1', name: 'Tressler’s Garage', contact: 'Dale Tressler', phone: '304-555-0142', town: 'Oakland', status: 'active', since: '2024' },
  { id: 'c2', name: 'Wolf Armor Coating', contact: 'Amy Wolf', phone: '301-555-0177', town: 'Grantsville', status: 'active', since: '2025' },
  { id: 'c3', name: 'Better Days Towing', contact: 'Ray Kimes', phone: '304-555-0109', town: 'Keyser', status: 'prospect', since: '' },
  { id: 'c4', name: 'Southern Auto Supply', contact: 'Jo Beall', phone: '301-555-0150', town: 'Cumberland', status: 'active', since: '2023' },
  { id: 'c5', name: 'Nu Finish Detailing', contact: 'Sam Riggs', phone: '304-555-0123', town: 'Petersburg', status: 'paused', since: '2024' },
];

let next = 7;
export const tasks = [
  { id: '1', title: 'Call Dale about the new booking page', client: 'c1', priority: 'high', due: today, done: false, notes: '' },
  { id: '2', title: 'Send the spring proposal', client: 'c3', priority: 'high', due: today, done: false, notes: 'Two pages and a booking form.' },
  { id: '3', title: 'Photos for the coating gallery', client: 'c2', priority: 'normal', due: day(1), done: false, notes: '' },
  { id: '4', title: 'Renew Southern Auto’s domain', client: 'c4', priority: 'normal', due: day(3), done: false, notes: '' },
  { id: '5', title: 'Invoice for November hosting', client: 'c4', priority: 'low', due: day(-1), done: true, notes: '' },
  { id: '6', title: 'Check the detailing site’s forms', client: 'c5', priority: 'low', due: day(6), done: false, notes: '' },
];

export const clientName = (id) => clients.find((c) => c.id === id)?.name ?? '';

export function addTask({ title, client, priority, due }) {
  const task = { id: String(next++), title: title.trim(), client: client ?? '', priority: priority || 'normal', due: /^\d{4}-\d{2}-\d{2}$/.test(due ?? '') ? due : today, done: false, notes: '' };
  tasks.unshift(task);
  return task;
}

export const findTask = (id) => tasks.find((t) => t.id === id) ?? null;
export const isToday = (date) => date === today;
export const isLate = (date) => date < today;
