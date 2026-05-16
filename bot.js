require('dotenv').config();

const {
  ActivityType,
  AttachmentBuilder,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
} = require('discord.js');
const { scrapeGoogleMaps, toCsv, normalizeLimit } = require('./googlemaps');

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID || '1505038832003973220';
const DEFAULT_LIMIT = parseInt(process.env.MAPS_DEFAULT_LIMIT || '20', 10);
const MAX_LIMIT = parseInt(process.env.MAPS_MAX_LIMIT || '100', 10);
const LANGUAGE = process.env.MAPS_LANGUAGE || 'es';
const HEADLESS = String(process.env.MAPS_HEADLESS || 'true').toLowerCase() !== 'false';
const PROGRESS_EVERY = Math.max(1, parseInt(process.env.MAPS_PROGRESS_EVERY || '3', 10));
const JOB_TIMEOUT_MS = parseInt(process.env.MAPS_JOB_TIMEOUT_MS || '240000', 10);

if (!TOKEN) {
  console.error('[fatal] DISCORD_TOKEN is missing. Copy .env.example to .env and set it there.');
  process.exit(1);
}

const commands = [
  new SlashCommandBuilder()
    .setName('maps')
    .setDescription('Busca negocios en Google Maps y exporta resultados')
    .addSubcommand((sub) =>
      sub
        .setName('buscar')
        .setDescription('Busca negocios por texto y ubicacion')
        .addStringOption((o) =>
          o
            .setName('query')
            .setDescription('Ejemplo: restaurantes en Madrid')
            .setRequired(true),
        )
        .addIntegerOption((o) =>
          o
            .setName('limite')
            .setDescription(`Maximo de resultados. Default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}`)
            .setMinValue(1)
            .setMaxValue(MAX_LIMIT),
        )
        .addStringOption((o) =>
          o
            .setName('ubicacion')
            .setDescription('Opcional: lat,lng para centrar la busqueda'),
        )
        .addStringOption((o) =>
          o
            .setName('formato')
            .setDescription('Formato del archivo adjunto')
            .addChoices(
              { name: 'JSON', value: 'json' },
              { name: 'CSV', value: 'csv' },
            ),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('estado').setDescription('Muestra estado del bot'),
    )
    .addSubcommand((sub) =>
      sub.setName('help').setDescription('Muestra ayuda rapida'),
    ),
].map((command) => command.toJSON());

const rest = new REST({ version: '10' }).setToken(TOKEN);
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const activeJobs = new Map();
const bootTime = Date.now();

async function registerCommands() {
  console.log('[discord] Registering global slash commands...');
  await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
  console.log('[discord] Slash commands registered.');
}

function safeFileName(value) {
  return String(value || 'resultados')
    .normalize('NFKD')
    .replace(/[^\w.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'resultados';
}

function buildHelpEmbed() {
  return new EmbedBuilder()
    .setTitle('Google Maps Scraper Bot')
    .setColor(0x4285f4)
    .setDescription('Bot de Discord con slash commands para extraer negocios de Google Maps.')
    .addFields(
      {
        name: '/maps buscar',
        value: 'Busca negocios y devuelve resumen + archivo JSON o CSV.',
      },
      {
        name: 'Ejemplos',
        value:
          '`/maps buscar query: restaurantes en Madrid limite: 20 formato: CSV`\n' +
          '`/maps buscar query: dentistas ubicacion: 40.4168,-3.7038 limite: 30`',
      },
      {
        name: 'Datos',
        value: 'Nombre, categoria, rating, reviews, telefono, web, direccion, coordenadas, place_id, horario y enlaces.',
      },
    )
    .setFooter({ text: 'Referencia tecnica: gosom/google-maps-scraper' });
}

function buildStatusEmbed() {
  const uptimeSec = Math.floor((Date.now() - bootTime) / 1000);
  return new EmbedBuilder()
    .setTitle('Estado')
    .setColor(0x34a853)
    .addFields(
      { name: 'Bot', value: client.user?.tag || 'iniciando', inline: true },
      { name: 'Jobs activos', value: String(activeJobs.size), inline: true },
      { name: 'Uptime', value: `${uptimeSec}s`, inline: true },
      { name: 'Limite maximo', value: String(MAX_LIMIT), inline: true },
      { name: 'Idioma', value: LANGUAGE, inline: true },
      { name: 'Headless', value: String(HEADLESS), inline: true },
    )
    .setTimestamp();
}

function buildResultsEmbed(query, results) {
  const embed = new EmbedBuilder()
    .setTitle(`Resultados: ${query}`)
    .setColor(0x34a853)
    .setDescription(`Se encontraron ${results.length} negocios.`)
    .setTimestamp();

  for (const item of results.slice(0, 10)) {
    const rating = item.rating ? `${item.rating} estrellas` : 'sin rating';
    const reviews = item.reviewCount ? `${Number(item.reviewCount).toLocaleString('es')} reviews` : 'sin reviews';
    const lines = [
      `${rating} | ${reviews}`,
      item.category ? `Categoria: ${item.category}` : '',
      item.phone ? `Telefono: ${item.phone}` : '',
      item.website ? `Web: ${item.website}` : '',
      item.address ? `Direccion: ${item.address}` : '',
    ].filter(Boolean);

    embed.addFields({
      name: `${item.index}. ${String(item.name || 'Sin nombre').slice(0, 240)}`,
      value: lines.join('\n').slice(0, 1024) || 'Sin datos adicionales',
      inline: false,
    });
  }

  if (results.length > 10) {
    embed.setFooter({ text: `Mostrando 10 de ${results.length}. Archivo completo adjunto.` });
  }

  return embed;
}

async function handleSearch(interaction) {
  const query = interaction.options.getString('query', true).trim();
  const limit = normalizeLimit(interaction.options.getInteger('limite') || DEFAULT_LIMIT, MAX_LIMIT);
  const location = (interaction.options.getString('ubicacion') || '').trim();
  const format = interaction.options.getString('formato') || 'json';
  const jobKey = `${interaction.guildId || 'dm'}:${interaction.user.id}`;

  if (activeJobs.has(jobKey)) {
    await interaction.reply({ content: 'Ya tienes una busqueda en curso. Espera a que termine.', ephemeral: true });
    return;
  }

  activeJobs.set(jobKey, { query, startedAt: Date.now() });
  await interaction.deferReply();

  try {
    let lastEdit = 0;
    const results = await Promise.race([
      scrapeGoogleMaps({
        query,
        maxResults: limit,
        headless: HEADLESS,
        language: LANGUAGE,
        location,
        onProgress: async (progress) => {
          if (!progress.name || progress.current % PROGRESS_EVERY !== 0) return;
          const now = Date.now();
          if (now - lastEdit < 3500) return;
          lastEdit = now;
          try {
            await interaction.editReply(`Buscando "${query}"... ${progress.current}/${progress.total}\nUltimo: ${progress.name}`);
          } catch {}
        },
      }),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`La busqueda supero el timeout de ${Math.round(JOB_TIMEOUT_MS / 1000)}s`)), JOB_TIMEOUT_MS);
      }),
    ]);

    if (!results.length) {
      await interaction.editReply(`No encontre resultados para "${query}".`);
      return;
    }

    const baseName = `resultados_${safeFileName(query)}`;
    const payload = format === 'csv' ? toCsv(results) : JSON.stringify(results, null, 2);
    const attachment = new AttachmentBuilder(Buffer.from(payload, 'utf8'), {
      name: `${baseName}.${format}`,
    });

    await interaction.editReply({
      content: null,
      embeds: [buildResultsEmbed(query, results)],
      files: [attachment],
    });
  } catch (err) {
    console.error('[maps]', err);
    const message = String(err?.message || err).slice(0, 900);
    await interaction.editReply(`Error ejecutando la busqueda: ${message}`);
  } finally {
    activeJobs.delete(jobKey);
  }
}

client.once('clientReady', async () => {
  client.user.setActivity('/maps buscar', { type: ActivityType.Watching });
  console.log(`[discord] Logged in as ${client.user.tag}`);
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== 'maps') return;
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'help') return interaction.reply({ embeds: [buildHelpEmbed()] });
  if (subcommand === 'estado') return interaction.reply({ embeds: [buildStatusEmbed()], ephemeral: true });
  if (subcommand === 'buscar') return handleSearch(interaction);
});

client.on('error', (err) => console.error('[discord:error]', err));
client.on('warn', (message) => console.warn('[discord:warn]', message));

async function main() {
  if (process.argv.includes('--deploy-commands')) {
    await registerCommands();
    return;
  }
  await registerCommands();
  await client.login(TOKEN);
}

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
