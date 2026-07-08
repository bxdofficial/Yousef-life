// نظام حياة يوسف - الباك إند (Hono + Cloudflare D1)
import { Hono } from 'hono'
import { cors } from 'hono/cors'

type Bindings = { DB: D1Database }

const app = new Hono<{ Bindings: Bindings }>()
app.use('/api/*', cors())

// ==================== المهام Tasks ====================
app.get('/api/tasks', async (c) => {
  const { date, category, status } = c.req.query()
  let sql = 'SELECT * FROM tasks WHERE 1=1'
  const binds: any[] = []
  if (date) { sql += ' AND due_date = ?'; binds.push(date) }
  if (category) { sql += ' AND category = ?'; binds.push(category) }
  if (status === 'done') sql += ' AND done = 1'
  if (status === 'pending') sql += ' AND done = 0'
  sql += ' ORDER BY done ASC, priority ASC, due_time ASC, order_index ASC'
  const { results } = await c.env.DB.prepare(sql).bind(...binds).all()
  return c.json(results)
})

app.post('/api/tasks', async (c) => {
  const b = await c.req.json()
  const r = await c.env.DB.prepare(
    `INSERT INTO tasks (title, description, category, priority, due_date, due_time, recurring)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(b.title, b.description || '', b.category || 'personal', b.priority || 2,
         b.due_date || null, b.due_time || null, b.recurring || '').run()
  return c.json({ id: r.meta.last_row_id, ok: true })
})

app.put('/api/tasks/:id', async (c) => {
  const id = c.req.param('id')
  const b = await c.req.json()
  await c.env.DB.prepare(
    `UPDATE tasks SET title=?, description=?, category=?, priority=?, due_date=?, due_time=?, recurring=? WHERE id=?`
  ).bind(b.title, b.description || '', b.category, b.priority, b.due_date || null, b.due_time || null, b.recurring || '', id).run()
  return c.json({ ok: true })
})

app.patch('/api/tasks/:id/toggle', async (c) => {
  const id = c.req.param('id')
  const task: any = await c.env.DB.prepare('SELECT * FROM tasks WHERE id=?').bind(id).first()
  if (!task) return c.notFound()
  const newDone = task.done ? 0 : 1
  await c.env.DB.prepare(`UPDATE tasks SET done=?, done_at=? WHERE id=?`)
    .bind(newDone, newDone ? new Date().toISOString() : null, id).run()
  // مهمة متكررة اتعملت؟ أنشئ النسخة الجاية
  if (newDone && task.recurring) {
    const days = task.recurring === 'daily' ? 1 : task.recurring === 'weekly' ? 7 : 30
    const next = new Date(task.due_date + 'T00:00:00')
    next.setDate(next.getDate() + days)
    const nd = next.toISOString().slice(0, 10)
    const exists = await c.env.DB.prepare('SELECT id FROM tasks WHERE title=? AND due_date=? AND done=0').bind(task.title, nd).first()
    if (!exists) {
      await c.env.DB.prepare(
        `INSERT INTO tasks (title, description, category, priority, due_date, due_time, recurring)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(task.title, task.description, task.category, task.priority, nd, task.due_time, task.recurring).run()
    }
  }
  return c.json({ ok: true, done: newDone })
})

// ترحيل المهام المتأخرة لبكرة (أو النهارده)
app.post('/api/tasks/rollover', async (c) => {
  const today = (await c.req.json()).today
  const r = await c.env.DB.prepare(
    `UPDATE tasks SET due_date=? WHERE done=0 AND due_date < ? AND due_date IS NOT NULL`
  ).bind(today, today).run()
  return c.json({ ok: true, moved: r.meta.changes })
})

app.delete('/api/tasks/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM tasks WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

// ==================== العادات Habits ====================
app.get('/api/habits', async (c) => {
  const { results: habits } = await c.env.DB.prepare('SELECT * FROM habits WHERE active=1 ORDER BY id').all()
  const { results: logs } = await c.env.DB.prepare(
    `SELECT * FROM habit_logs WHERE log_date >= date('now','localtime','-60 day')`
  ).all()
  return c.json({ habits, logs })
})

app.post('/api/habits', async (c) => {
  const b = await c.req.json()
  const r = await c.env.DB.prepare(
    'INSERT INTO habits (name, icon, category, target_per_week) VALUES (?, ?, ?, ?)'
  ).bind(b.name, b.icon || '✅', b.category || 'personal', b.target_per_week || 7).run()
  return c.json({ id: r.meta.last_row_id, ok: true })
})

app.post('/api/habits/:id/toggle', async (c) => {
  const id = c.req.param('id')
  const { date } = await c.req.json()
  const exists = await c.env.DB.prepare('SELECT id FROM habit_logs WHERE habit_id=? AND log_date=?').bind(id, date).first()
  if (exists) {
    await c.env.DB.prepare('DELETE FROM habit_logs WHERE habit_id=? AND log_date=?').bind(id, date).run()
    return c.json({ ok: true, checked: false })
  }
  await c.env.DB.prepare('INSERT INTO habit_logs (habit_id, log_date) VALUES (?, ?)').bind(id, date).run()
  return c.json({ ok: true, checked: true })
})

app.delete('/api/habits/:id', async (c) => {
  await c.env.DB.prepare('UPDATE habits SET active=0 WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

// ==================== الأهداف Goals ====================
app.get('/api/goals', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM goals ORDER BY level DESC, id').all()
  return c.json(results)
})

app.post('/api/goals', async (c) => {
  const b = await c.req.json()
  const r = await c.env.DB.prepare(
    'INSERT INTO goals (title, description, level, parent_id, category, period) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(b.title, b.description || '', b.level || 'week', b.parent_id || null, b.category || 'personal', b.period || '').run()
  return c.json({ id: r.meta.last_row_id, ok: true })
})

app.put('/api/goals/:id', async (c) => {
  const b = await c.req.json()
  await c.env.DB.prepare('UPDATE goals SET title=?, description=?, progress=?, done=? WHERE id=?')
    .bind(b.title, b.description || '', b.progress || 0, b.done || 0, c.req.param('id')).run()
  return c.json({ ok: true })
})

app.patch('/api/goals/:id/progress', async (c) => {
  const { progress } = await c.req.json()
  await c.env.DB.prepare('UPDATE goals SET progress=?, done=? WHERE id=?')
    .bind(progress, progress >= 100 ? 1 : 0, c.req.param('id')).run()
  return c.json({ ok: true })
})

app.delete('/api/goals/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM goals WHERE id=? OR parent_id=?').bind(c.req.param('id'), c.req.param('id')).run()
  return c.json({ ok: true })
})

// ==================== المناسبات Events ====================
app.get('/api/events', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM events ORDER BY event_date').all()
  return c.json(results)
})

app.post('/api/events', async (c) => {
  const b = await c.req.json()
  const r = await c.env.DB.prepare(
    'INSERT INTO events (title, event_type, person_name, relation, event_date, yearly, remind_days, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(b.title, b.event_type || 'other', b.person_name || '', b.relation || '', b.event_date, b.yearly ?? 1, b.remind_days || '7,2,0', b.notes || '').run()
  return c.json({ id: r.meta.last_row_id, ok: true })
})

app.delete('/api/events/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM events WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

// ==================== التعلم Learning ====================
app.get('/api/learning', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM learning ORDER BY status="active" DESC, priority ASC, id').all()
  return c.json(results)
})

app.post('/api/learning', async (c) => {
  const b = await c.req.json()
  const r = await c.env.DB.prepare(
    'INSERT INTO learning (title, item_type, source, url, priority, status, free, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(b.title, b.item_type || 'course', b.source || '', b.url || '', b.priority || 2, b.status || 'planned', b.free ?? 1, b.notes || '').run()
  return c.json({ id: r.meta.last_row_id, ok: true })
})

app.put('/api/learning/:id', async (c) => {
  const b = await c.req.json()
  await c.env.DB.prepare('UPDATE learning SET title=?, status=?, progress=?, spent_hours=?, notes=? WHERE id=?')
    .bind(b.title, b.status, b.progress || 0, b.spent_hours || 0, b.notes || '', c.req.param('id')).run()
  return c.json({ ok: true })
})

app.patch('/api/learning/:id/log-hours', async (c) => {
  const { hours } = await c.req.json()
  await c.env.DB.prepare('UPDATE learning SET spent_hours = spent_hours + ? WHERE id=?').bind(hours, c.req.param('id')).run()
  return c.json({ ok: true })
})

app.delete('/api/learning/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM learning WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

// ==================== الفلوس Money ====================
app.get('/api/money', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM money ORDER BY entry_date DESC, id DESC LIMIT 200').all()
  const summary: any = await c.env.DB.prepare(
    `SELECT
      COALESCE(SUM(CASE WHEN entry_type='income' THEN amount END),0) AS income,
      COALESCE(SUM(CASE WHEN entry_type='expense' THEN amount END),0) AS expense,
      COALESCE(SUM(CASE WHEN entry_type='sadaqa' THEN amount END),0) AS sadaqa,
      COALESCE(SUM(CASE WHEN entry_type='saving' THEN amount END),0) AS saving
     FROM money`
  ).first()
  return c.json({ entries: results, summary })
})

app.post('/api/money', async (c) => {
  const b = await c.req.json()
  const r = await c.env.DB.prepare(
    'INSERT INTO money (amount, entry_type, source, notes, entry_date) VALUES (?, ?, ?, ?, ?)'
  ).bind(b.amount, b.entry_type || 'income', b.source || '', b.notes || '', b.entry_date || new Date().toISOString().slice(0, 10)).run()
  return c.json({ id: r.meta.last_row_id, ok: true })
})

app.delete('/api/money/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM money WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

// ==================== أفكار المحتوى Content ====================
app.get('/api/content', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM content_ideas ORDER BY id DESC').all()
  return c.json(results)
})

app.post('/api/content', async (c) => {
  const b = await c.req.json()
  const r = await c.env.DB.prepare(
    'INSERT INTO content_ideas (title, description, platform, status) VALUES (?, ?, ?, ?)'
  ).bind(b.title, b.description || '', b.platform || 'youtube', b.status || 'idea').run()
  return c.json({ id: r.meta.last_row_id, ok: true })
})

app.patch('/api/content/:id/status', async (c) => {
  const { status } = await c.req.json()
  await c.env.DB.prepare('UPDATE content_ideas SET status=? WHERE id=?').bind(status, c.req.param('id')).run()
  return c.json({ ok: true })
})

app.delete('/api/content/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM content_ideas WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

// ==================== اليوميات Journal ====================
app.get('/api/journal', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM journal ORDER BY entry_date DESC, id DESC LIMIT 100').all()
  return c.json(results)
})

app.post('/api/journal', async (c) => {
  const b = await c.req.json()
  const r = await c.env.DB.prepare(
    'INSERT INTO journal (content, mood, entry_type, entry_date) VALUES (?, ?, ?, ?)'
  ).bind(b.content, b.mood || '', b.entry_type || 'note', b.entry_date || new Date().toISOString().slice(0, 10)).run()
  return c.json({ id: r.meta.last_row_id, ok: true })
})

app.delete('/api/journal/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM journal WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

// ==================== الإحصائيات Stats ====================
app.get('/api/stats', async (c) => {
  const db = c.env.DB
  const week: any = await db.prepare(
    `SELECT COUNT(*) AS total, SUM(done) AS done FROM tasks WHERE due_date >= date('now','localtime','-6 day') AND due_date <= date('now','localtime')`
  ).first()
  const month: any = await db.prepare(
    `SELECT COUNT(*) AS total, SUM(done) AS done FROM tasks WHERE due_date >= date('now','localtime','start of month')`
  ).first()
  const { results: daily } = await db.prepare(
    `SELECT due_date AS d, COUNT(*) AS total, SUM(done) AS done FROM tasks
     WHERE due_date >= date('now','localtime','-13 day') AND due_date <= date('now','localtime')
     GROUP BY due_date ORDER BY due_date`
  ).all()
  const { results: habitWeek } = await db.prepare(
    `SELECT log_date AS d, COUNT(*) AS cnt FROM habit_logs
     WHERE log_date >= date('now','localtime','-6 day') GROUP BY log_date ORDER BY log_date`
  ).all()
  const { results: byCat } = await db.prepare(
    `SELECT category, COUNT(*) AS total, SUM(done) AS done FROM tasks
     WHERE due_date >= date('now','localtime','-29 day') GROUP BY category`
  ).all()
  const learn: any = await db.prepare('SELECT COALESCE(SUM(spent_hours),0) AS hours FROM learning').first()
  return c.json({ week, month, daily, habitWeek, byCat, learnHours: learn.hours })
})

// ==================== الإعدادات ====================
app.get('/api/settings', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM settings').all()
  const obj: any = {}
  for (const r of results as any[]) obj[r.key] = r.value
  return c.json(obj)
})

app.post('/api/settings', async (c) => {
  const b = await c.req.json()
  for (const [k, v] of Object.entries(b)) {
    await c.env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(k, v).run()
  }
  return c.json({ ok: true })
})

// ==================== الصفحة الرئيسية ====================
app.get('/', (c) => {
  return c.html(`<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <meta name="theme-color" content="#0f172a">
  <title>نظام حياة يوسف 🚀</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🚀</text></svg>">
  <script src="https://cdn.tailwindcss.com"></script>
  <script>
    tailwind.config = {
      darkMode: 'class',
      theme: { extend: { fontFamily: { cairo: ['Cairo','sans-serif'] } } }
    }
  </script>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;900&display=swap" rel="stylesheet">
  <link href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.4.0/css/all.min.css" rel="stylesheet">
  <link href="/static/style.css" rel="stylesheet">
</head>
<body class="font-cairo bg-slate-100 dark:bg-slate-950 text-slate-800 dark:text-slate-100 min-h-screen transition-colors">

  <!-- الهيدر -->
  <header class="sticky top-0 z-40 bg-white/80 dark:bg-slate-900/80 backdrop-blur border-b border-slate-200 dark:border-slate-800">
    <div class="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between">
      <div class="flex items-center gap-2">
        <span class="text-2xl">🚀</span>
        <div>
          <h1 id="header-title" class="font-bold text-lg leading-tight">نظام حياة يوسف</h1>
          <p id="header-date" class="text-xs text-slate-500 dark:text-slate-400"></p>
        </div>
      </div>
      <div class="flex items-center gap-2">
        <div id="header-prayer" class="hidden sm:flex items-center gap-1 text-sm bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 px-3 py-1.5 rounded-full"></div>
        <button id="theme-toggle" class="w-9 h-9 rounded-full bg-slate-200 dark:bg-slate-800 flex items-center justify-center hover:scale-105 transition" title="الوضع الغامق/الفاتح">
          <i class="fas fa-moon dark:hidden"></i><i class="fas fa-sun hidden dark:inline text-yellow-400"></i>
        </button>
      </div>
    </div>
  </header>

  <!-- المحتوى -->
  <main id="main-content" class="max-w-5xl mx-auto px-4 py-5 pb-28"></main>

  <!-- زرار الإضافة السريعة -->
  <button id="fab-add" class="fixed bottom-24 left-4 sm:bottom-6 w-14 h-14 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 text-white text-2xl shadow-lg shadow-indigo-500/40 hover:scale-110 transition z-40">
    <i class="fas fa-plus"></i>
  </button>

  <!-- التنقل السفلي (موبايل أولًا) -->
  <nav id="bottom-nav" class="fixed bottom-0 inset-x-0 z-40 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800">
    <div class="max-w-5xl mx-auto flex overflow-x-auto no-scrollbar">
      <button data-view="dashboard" class="nav-btn"><i class="fas fa-home"></i><span>الرئيسية</span></button>
      <button data-view="tasks" class="nav-btn"><i class="fas fa-list-check"></i><span>المهام</span></button>
      <button data-view="habits" class="nav-btn"><i class="fas fa-fire"></i><span>العادات</span></button>
      <button data-view="goals" class="nav-btn"><i class="fas fa-bullseye"></i><span>الأهداف</span></button>
      <button data-view="calendar" class="nav-btn"><i class="fas fa-calendar"></i><span>التقويم</span></button>
      <button data-view="learning" class="nav-btn"><i class="fas fa-graduation-cap"></i><span>التعلم</span></button>
      <button data-view="money" class="nav-btn"><i class="fas fa-coins"></i><span>الفلوس</span></button>
      <button data-view="content" class="nav-btn"><i class="fas fa-video"></i><span>المحتوى</span></button>
      <button data-view="journal" class="nav-btn"><i class="fas fa-book"></i><span>اليوميات</span></button>
      <button data-view="stats" class="nav-btn"><i class="fas fa-chart-line"></i><span>إحصائيات</span></button>
    </div>
  </nav>

  <!-- المودال العام -->
  <div id="modal-overlay" class="fixed inset-0 bg-black/60 z-50 hidden items-end sm:items-center justify-center p-0 sm:p-4">
    <div id="modal-box" class="bg-white dark:bg-slate-900 w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl max-h-[90vh] overflow-y-auto shadow-2xl"></div>
  </div>

  <!-- التوست -->
  <div id="toast" class="fixed top-16 left-1/2 -translate-x-1/2 z-[60] hidden bg-slate-900 dark:bg-white text-white dark:text-slate-900 px-4 py-2 rounded-full text-sm shadow-lg"></div>

  <script src="https://cdn.jsdelivr.net/npm/axios@1.6.0/dist/axios.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/adhan@4.4.3/Adhan.js"></script>
  <script src="/static/app.js"></script>
  <script src="/static/views.js"></script>
  <script src="/static/views2.js"></script>
  <script>window.addEventListener('DOMContentLoaded', () => App.init())</script>
</body>
</html>`)
})

export default app
