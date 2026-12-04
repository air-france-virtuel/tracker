// Message Discord pour #mises-à-jour-tracker quand une version est publiée (appelé par release.yml).
// Écrit le JSON du message sur la sortie standard ; le workflow l'envoie au webhook DISCORD_WEBHOOK_MAJ.
// Discord limite la description d'un message à 4 096 caractères : au-delà, on renvoie vers la page de la version.
const v = require('../package.json').version;
const c = require('../src/changelog.json').find((x) => x.version === v) || { added: [], removed: [], fixed: [] };
const repo = process.env.GITHUB_REPOSITORY || 'air-france-virtuel/tracker';
const page = 'https://github.com/' + repo + '/releases/tag/v' + v;
const dl = 'https://github.com/' + repo + '/releases/latest/download/LesAilesTricolores-Tracker-Setup.exe';
const clean = (s) => String(s).replace(/@/g, '@​'); // jamais de mention @everyone
const MAX = 3600;
let text = '', left = 0;
for (const [title, list] of [['✨ Ajouté', c.added], ['🗑️ Retiré', c.removed], ['🛠️ Corrigé', c.fixed]]) {
  if (!list || !list.length) continue;
  let head = '\n**' + title + '**\n';
  for (const item of list) {
    const line = '• ' + clean(item) + '\n';
    if (text.length + head.length + line.length > MAX) { left++; continue; }
    text += head + line; head = '';
  }
}
if (left) text += '\n… et ' + left + ' autre' + (left > 1 ? 's' : '') + ' changement' + (left > 1 ? 's' : '') + ' : [tout voir sur la page de la version](' + page + ')\n';
text += '\n📥 [Télécharger le tracker](' + dl + ') · le tracker se met aussi à jour tout seul au prochain lancement.';
process.stdout.write(JSON.stringify({
  username: 'Les Ailes Tricolores',
  allowed_mentions: { parse: [] },
  embeds: [{ title: '🚀 Tracker Les Ailes Tricolores · version ' + v, url: page, description: text.trim(), color: 0x0A1E4A,
    footer: { text: 'Mise à jour du tracker' }, timestamp: new Date().toISOString() }]
}));
