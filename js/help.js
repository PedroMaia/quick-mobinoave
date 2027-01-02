/**
 * MAVE Bus Tracking - "Ajuda" page, opened from the "?" in the header
 */

const Help = {
    initialized: false,

    SCREENS: [
        ['Paragens', 'Mapa com todas as paragens. Procure por paragem, linha, morada ou código postal. As suas favoritas aparecem em cima.'],
        ['Página da paragem', 'Próximos autocarros de cada linha. Aqui pode criar um alerta, ver o autocarro no mapa e ver as viagens de hoje.'],
        ['Perto', 'Paragens à sua volta, por distância. Pode mudar o raio de alcance.'],
        ['Mapa', 'Todos os autocarros em circulação. Toque num autocarro para ver a próxima paragem e o atraso, ou para o seguir.'],
        ['Linhas', 'Em “Todas as linhas”, abra uma linha para ver as paragens, o percurso e o horário. Em “Origem e destino”, procure linhas diretas entre dois locais.'],
        ['Horários', 'Horário de uma linha no dia que escolher, desde o início ou a partir de uma paragem.'],
        ['Definições', 'Som e minutos dos alertas, raio, favoritos, vistas do mapa e dados guardados.']
    ],

    // [example as shown in the app (HTML), meaning]
    LEGEND: [
        ['<span class="line-sign help-line">101</span>', 'Número da linha, na cor da linha.'],
        ['<span class="fav-time live"><span class="live-dot" aria-hidden="true"></span>4 min</span>', 'Ponto verde: tempo real. O autocarro chega em 4 minutos.'],
        ['<span class="fav-time">14:35</span>', 'Sem ponto: hora prevista no horário.'],
        ['<span class="fav-time live"><span class="live-dot" aria-hidden="true"></span>~12 min</span>', 'O autocarro ainda não saiu do início da linha.'],
        ['<span class="fav-time live"><span class="live-dot" aria-hidden="true"></span>A chegar</span>', 'O autocarro está mesmo a chegar.'],
        ['<span class="fav-time live late"><span class="live-dot" aria-hidden="true"></span>Atrasado</span>', 'Já passou da hora, mas o autocarro ainda não passou na paragem.'],
        ['<span class="schedule-time next">14:35</span>', 'Nos horários, a amarelo: próxima viagem.'],
        ['<span class="schedule-time running">14:05</span>', 'Nos horários, a verde: viagem a decorrer.'],
        ['<span class="schedule-time past">13:35</span>', 'Nos horários, riscado: viagem que já terminou.'],
        ['<span class="favorite-mark" aria-hidden="true">★</span><span class="visually-hidden">Estrela</span>', 'Paragem favorita ou linha fixada.'],
        ['<span class="help-heart" aria-hidden="true">♥</span><span class="visually-hidden">Coração</span>', 'Adiciona ou remove a paragem das favoritas.'],
        ['<span aria-hidden="true">🔔</span><span class="visually-hidden">Sino</span>', 'Avisa quando o autocarro estiver perto. Mantenha a app aberta.'],
        ['<span aria-hidden="true">📡</span><span class="visually-hidden">Antena</span>', 'Mostra o autocarro em direto no mapa.'],
        ['<span aria-hidden="true">🕒</span><span class="visually-hidden">Relógio</span>', 'Mostra as viagens de hoje.'],
        ['<span class="legend-bus">100</span>', 'No mapa: autocarro e a sua linha.'],
        ['<span class="legend-group">3</span>', 'No mapa: vários autocarros juntos.'],
        ['<span class="legend-arrow" aria-hidden="true"></span><span class="visually-hidden">Seta</span>', 'No mapa: sentido da marcha.']
    ],

    /**
     * Called every time the page becomes visible
     */
    show() {
        if (!this.initialized) this.init();
        this.renderInstall();
    },

    init() {
        this.initialized = true;
        document.getElementById('helpContent').innerHTML = this.buildHTML();

        document.getElementById('helpTour').addEventListener('click', () => Onboarding.start());
        document.getElementById('helpInstall').addEventListener('click', async (e) => {
            if (!e.target.closest('button')) return;
            await Install.prompt();
            this.renderInstall();
        });
        window.addEventListener('beforeinstallprompt', () => this.renderInstall());
        window.addEventListener('appinstalled', () => this.renderInstall());
    },

    card(title, body) {
        return `
            <section class="card mb-3">
                <div class="card-body">
                    <h3 class="settings-title">${title}</h3>
                    ${body}
                </div>
            </section>
        `;
    },

    buildHTML() {
        const steps = `
            <ol class="help-steps">
                ${Onboarding.STEPS.map(step => `<li><strong>${step.title}.</strong> ${step.text}</li>`).join('')}
            </ol>
            <button type="button" id="helpTour" class="btn btn-primary">Ver guia outra vez</button>
        `;
        const screens = `
            <dl class="help-screens">
                ${this.SCREENS.map(([name, text]) => `<dt>${name}</dt><dd>${text}</dd>`).join('')}
            </dl>
        `;
        const legend = `
            <ul class="help-legend">
                ${this.LEGEND.map(([example, text]) => `<li><span class="help-sample">${example}</span><span>${text}</span></li>`).join('')}
            </ul>
        `;
        const noData = `
            <ul class="help-list">
                <li><strong>Erro de conexão:</strong> verifique a internet e toque em “Tentar novamente”.</li>
                <li><strong>Sem tempo real:</strong> a app mostra as horas previstas no horário.</li>
                <li><strong>Sem mais partidas hoje:</strong> veja outro dia em Horários.</li>
            </ul>
        `;
        // Same instructions as the location error, for this device
        const location = `
            <p>${App.escapeHTML(Geo.positionError({ code: 1 }).message)}</p>
            <p class="mb-0">Também pode usar a app sem localização: em Perto, toque em “Escolher no mapa”; em Paragens, procure uma morada.</p>
        `;

        return this.card('Como começar', steps) +
            this.card('Instalar no telemóvel', '<div id="helpInstall"></div>') +
            this.card('Ecrãs', screens) +
            this.card('Ícones, cores e estados', legend) +
            this.card('Quando não há dados', noData) +
            this.card('Localização bloqueada', location);
    },

    renderInstall() {
        const box = document.getElementById('helpInstall');
        if (!box) return;
        if (Install.installed) {
            box.innerHTML = '<p class="mb-0">App instalada ✓</p>';
        } else if (Install.deferred) {
            box.innerHTML = `<p>${Install.instructionsHTML()}</p><button type="button" class="btn btn-primary">Instalar app</button>`;
        } else {
            box.innerHTML = `<p class="mb-0">${Install.isMobile()
                ? Install.instructionsHTML()
                : 'Abra esta página no telemóvel para instalar a app no ecrã principal.'}</p>`;
        }
    }
};

window.Help = Help;
