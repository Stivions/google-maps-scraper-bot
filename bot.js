require('dotenv').config();
const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder, AttachmentBuilder, ActivityType } = require('discord.js');
const { scrapeGoogleMaps } = require('./googlemaps');
const path = require('path');
const fs = require('fs');

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.CLIENT_ID || '1505038832003973220';

if (!TOKEN) {
  console.error('[ERROR] Configura DISCORD_TOKEN en .env');
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

const commands = [
  new SlashCommandBuilder()
    .setName('maps')
    .setDescription('Busca negocios en Google Maps y extrae sus datos')
    .addSubcommand(sub =>
      sub.setName('buscar')
        .setDescription('Busca negocios por termino y ubicacion')
        .addStringOption(o => o.setName('query').setDescription('Que buscar (ej: restaurantes en Madrid)').setRequired(true))
        .addIntegerOption(o => o.setName('limite').setDescription('Maximo de resultados (1-50, default: 20)').setMinValue(1).setMaxValue(50))
        .addStringOption(o => o.setName('ubicacion').setDescription('Coordenadas lat,lng para centrar la busqueda'))
    )
    .addSubcommand(sub =>
      sub.setName('help')
        .setDescription('Muestra ayuda del bot')
    ),
];

const rest = new REST({ version: '10' }).setToken(TOKEN);

async function registerCommands() {
  try {
    console.log('[REGISTRY] Registrando slash commands...');
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands.map(c => c.toJSON()) });
    console.log('[REGISTRY] Slash commands registrados correctamente.');
  } catch (err) {
    console.error('[REGISTRY] Error al registrar:', err.message);
  }
}

const activeJobs = new Map();

client.once('ready', async () => {
  await registerCommands();
  client.user.setActivity('/maps buscar', { type: ActivityType.Watching });
  console.log(`[BOT] ${client.user.tag} listo!`);
  console.log('[BOT] Comandos disponibles: /maps buscar, /maps help');
});
client.once('clientReady', async () => {
  // Fallback for future discord.js v15+
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName !== 'maps') return;

  const subcommand = interaction.options.getSubcommand();

  if (subcommand === 'help') {
    const embed = new EmbedBuilder()
      .setTitle('📍 Google Maps Scraper Bot')
      .setColor(0x4285F4)
      .setDescription('Extrae datos de negocios desde Google Maps de forma automatica.\n\nBasado en [gosom/google-maps-scraper](https://github.com/gosom/google-maps-scraper)')
      .addFields(
        { name: '`/maps buscar <query>`', value: 'Busca negocios por termino.\nEj: `/maps buscar query: restaurantes en Madrid`' },
        { name: '`/maps buscar <query> [limite]`', value: 'Busca con limite.\nEj: `/maps buscar query: hoteles en Barcelona limite: 10`' },
        { name: '`/maps buscar <query> [ubicacion]`', value: 'Centra la busqueda en coordenadas.\nEj: `ubicacion: 40.4168,-3.7038`' },
        { name: 'Datos extraidos', value: 'Nombre, rating, reviews, telefono, web, direccion, categoria, coordenadas, place_id, horario, precio y mas' },
      )
      .setFooter({ text: 'Powered by Playwright + gosom/google-maps-scraper' });
    await interaction.reply({ embeds: [embed], ephemeral: false });
    return;
  }

  if (subcommand === 'buscar') {
    const query = interaction.options.getString('query', true);
    const limit = interaction.options.getInteger('limite') || 20;
    const location = interaction.options.getString('ubicacion') || '';

    const userId = interaction.user.id;
    if (activeJobs.has(userId)) {
      await interaction.reply({ content: 'Ya tienes una busqueda en curso. Espera que termine.', ephemeral: true });
      return;
    }
    activeJobs.set(userId, true);

    await interaction.deferReply();

    try {
      const results = await scrapeGoogleMaps({
        query,
        maxResults: limit,
        headless: true,
        language: 'es',
        location,
        onProgress: async (p) => {
          if (p.name && p.current % 3 === 0) {
            try {
              await interaction.editReply(`🔍 Buscando **"${query}"**... [${p.current}/${p.total}]\nUltimo: ${p.name}`);
            } catch {}
          }
        },
      });

      if (results.length === 0) {
        await interaction.editReply(`No se encontraron resultados para **"${query}"**.`);
        return;
      }

      const embed = new EmbedBuilder()
        .setTitle(`📍 Resultados: ${query}`)
        .setColor(0x34A853)
        .setDescription(`Se encontraron **${results.length}** negocios.`)
        .setTimestamp();

      const show = results.slice(0, 10);
      let fieldCount = 0;
      for (const item of show) {
        if (fieldCount >= 25) break;
        const stars = item.rating ? '★'.repeat(Math.round(item.rating)) + ` ${item.rating}` : '';
        const reviews = item.reviewCount ? ` (${Number(item.reviewCount).toLocaleString()} opiniones)` : '';
        const phone = item.phone ? `\n📞 ${item.phone}` : '';
        const web = item.website ? `\n🌐 ${item.website}` : '';
        const addr = item.address ? `\n📍 ${item.address}` : '';
        const price = item.priceRange ? ` ${item.priceRange}` : '';

        let value = `${stars}${reviews}${price}`;
        if (value.length > 0) value += phone + web;
        if (value.length === 0) value = addr || phone || web || 'Sin datos adicionales';
        if (value.length > 1024) value = value.substring(0, 1020) + '...';

        embed.addFields({
          name: `${item.index}. ${item.name}`,
          value,
          inline: false,
        });
        fieldCount++;
      }

      if (results.length > 10) {
        embed.setFooter({ text: `Mostrando 10 de ${results.length}. JSON completo adjunto.` });
      }

      const cleanData = results.map(r => ({
        index: r.index,
        name: r.name,
        category: r.category,
        categories: r.categories,
        rating: r.rating,
        reviewCount: r.reviewCount,
        reviewsPerRating: r.reviewsPerRating,
        phone: r.phone,
        website: r.website,
        address: r.address,
        completeAddress: r.completeAddress,
        latitude: r.latitude,
        longitude: r.longitude,
        placeId: r.placeId,
        cid: r.cid,
        status: r.status,
        timezone: r.timezone,
        priceRange: r.priceRange,
        plusCode: r.plusCode,
        openHours: r.openHours,
        popularTimes: r.popularTimes,
        description: r.description,
        link: r.link,
        thumbnail: r.thumbnail,
        reviewsLink: r.reviewsLink,
        menu: r.menu,
        owner: r.owner,
        reservations: r.reservations,
        orderOnline: r.orderOnline,
        images: r.images,
      }));

      const jsonFile = JSON.stringify(cleanData, null, 2);
      const attachment = new AttachmentBuilder(Buffer.from(jsonFile, 'utf-8'), {
        name: `resultados_${query.replace(/[^a-zA-Z0-9]/g, '_').substring(0, 40)}.json`,
        description: 'Resultados completos en JSON',
      });

      await interaction.editReply({ content: null, embeds: [embed], files: [attachment] });
    } catch (err) {
      console.error('[ERROR]', err.message);
      try {
        await interaction.editReply(`❌ Error: ${err.message.substring(0, 500)}`);
      } catch {}
    } finally {
      activeJobs.delete(userId);
    }
  }
});

client.login(TOKEN);
