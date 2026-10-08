// Full nav injection — replaces <div id="nav-root"> with the complete navbar.
// Every page just needs: <div id="nav-root"></div>
(function() {
    var root = document.getElementById('nav-root');
    if (!root) return;

    var path = window.location.pathname;

    // Square tab marker: red when active, dim white otherwise. Smooth + spaced.
    function deskLink(href, label, isActive, extraClass) {
        return '<a href="' + href + '" class="group flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold tracking-widest uppercase transition-all duration-300 ' + (isActive ? '!text-white' : 'text-gray-500 hover:text-white') + ' ' + (extraClass || '') + '">' +
            '<span class="w-1.5 h-1.5 shrink-0 transition-all duration-300 ' + (isActive ? 'bg-red-600 scale-110' : 'bg-white/25 group-hover:bg-white/70') + '"></span>' +
            '<span>' + label + '</span>' +
        '</a>';
    }

    root.innerHTML =
    '<nav class="nav-glass fixed w-full top-0 z-50">' +
        '<div class="max-w-7xl mx-auto px-6 lg:px-8">' +
            '<div class="flex items-center justify-between h-20">' +
                '<div class="flex-shrink-0 flex items-center">' +
                    '<a href="/index.html" class="flex items-center gap-3">' +
                        '<img src="/logo.png" alt="Logo" class="h-9">' +
                        '<span class="text-white font-bold text-lg tracking-widest sm:tracking-[0.2em] uppercase pt-0.5">CAPEVERSE</span>' +
                    '</a>' +
                '</div>' +

                // Desktop nav (hidden on mobile)
                '<div class="hidden md:flex items-center gap-1">' +
                    deskLink('/index.html', 'Home', path === '/index.html' || path === '/') +
                    deskLink('/about.html', 'About', path === '/about.html') +
                    deskLink('/preview.html', 'Preview', path === '/preview.html', 'auth-hidden') +
                    deskLink('/claim.html', 'Earn', path === '/claim.html', 'auth-visible hidden') +
                    deskLink('/history.html', 'Orders', path === '/history.html', 'auth-visible hidden') +
                    deskLink('/support.html', 'Support', path === '/support.html') +
                    deskLink('/account.html', 'Account', path === '/account.html', 'auth-visible hidden') +
                    '<a href="#" id="nav-discord" target="_blank" class="group flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-gray-500 hover:text-[#5865F2] tracking-widest uppercase transition-all duration-300">' +
                        '<span class="w-1.5 h-1.5 shrink-0 bg-white/25 group-hover:bg-[#5865F2] transition-all duration-300"></span>' +
                        '<span>Discord</span>' +
                    '</a>' +
                    '<a href="/login.html" class="auth-hidden px-3.5 py-2 text-xs font-semibold text-emerald-500 hover:text-emerald-400 tracking-widest uppercase transition-all duration-300">Login</a>' +
                    '<a href="/register.html" class="auth-hidden ml-1 px-5 py-2.5 text-xs font-black text-black bg-white hover:bg-gray-200 rounded-lg tracking-widest uppercase transition-all duration-300">Sign up</a>' +
                '</div>' +

                // Mobile menu button
                '<button id="mobile-menu-btn" class="md:hidden text-gray-400 hover:text-white focus:outline-none p-2 transition-colors">' +
                    '<svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6h16M4 12h16M4 18h16"></path></svg>' +
                '</button>' +
            '</div>' +
        '</div>' +

        // Mobile menu dropdown
        '<div id="mobile-menu" class="md:hidden hidden bg-[#050505] border-b border-white/5 absolute w-full left-0 top-20 shadow-2xl z-50">' +
            '<div class="px-6 py-6 space-y-1">' +
                '<a href="/index.html" class="block px-4 py-3 text-xs font-semibold text-gray-400 tracking-widest uppercase hover:text-white hover:bg-white/5 rounded-md transition-colors">Home</a>' +
                '<a href="/about.html" class="block px-4 py-3 text-xs font-semibold text-gray-400 tracking-widest uppercase hover:text-white hover:bg-white/5 rounded-md transition-colors">About</a>' +
                '<a href="/preview.html" class="auth-hidden block px-4 py-3 text-xs font-semibold text-gray-400 tracking-widest uppercase hover:text-white hover:bg-white/5 rounded-md transition-colors">Preview</a>' +
                '<a href="/claim.html" class="auth-visible hidden block px-4 py-3 text-xs font-semibold text-gray-400 tracking-widest uppercase hover:text-white hover:bg-white/5 rounded-md transition-colors">Earn</a>' +
                '<a href="/history.html" class="auth-visible hidden block px-4 py-3 text-xs font-semibold text-gray-400 tracking-widest uppercase hover:text-white hover:bg-white/5 rounded-md transition-colors">Orders</a>' +
                '<a href="/support.html" class="block px-4 py-3 text-xs font-semibold text-gray-400 tracking-widest uppercase hover:text-white hover:bg-white/5 rounded-md transition-colors">Support</a>' +
                '<a href="#" id="nav-discord-mobile" target="_blank" class="block px-4 py-3 text-xs font-semibold text-gray-400 tracking-widest uppercase hover:text-[#5865F2] hover:bg-white/5 rounded-md transition-colors">Discord</a>' +
                '<a href="/login.html" class="auth-hidden block px-4 py-3 text-xs font-semibold text-emerald-500 tracking-widest uppercase hover:text-emerald-400 hover:bg-white/5 rounded-md transition-colors">Login</a>' +
                '<a href="/register.html" class="auth-hidden block px-4 py-3 text-xs font-black text-black bg-white hover:bg-gray-200 tracking-widest uppercase rounded-md transition-colors">Sign up</a>' +
            '</div>' +
        '</div>' +
    '</nav>';

    // Mobile menu toggle
    var btn = document.getElementById('mobile-menu-btn');
    var menu = document.getElementById('mobile-menu');
    if (btn && menu) {
        btn.addEventListener('click', function() { menu.classList.toggle('hidden'); });
    }

    // Global minimalist dark-gray scrollbar (every scrollable area, every page)
    var sbStyle = document.createElement('style');
    sbStyle.textContent = '*::-webkit-scrollbar{width:8px;height:8px}' +
        '*::-webkit-scrollbar-track{background:transparent}' +
        '*::-webkit-scrollbar-thumb{background:#3a3a3a;border-radius:8px}' +
        '*::-webkit-scrollbar-thumb:hover{background:#555}' +
        '*{scrollbar-width:thin;scrollbar-color:#3a3a3a transparent}';
    document.head.appendChild(sbStyle);

    // Wire Discord link from /api/config
    function setDiscord(el, cfg) {
        if (el) el.href = cfg && cfg.discordInviteLink ? cfg.discordInviteLink : 'https://discord.gg/tgCFxYD948';
    }
    fetch('/api/config').then(function(r){ return r.json(); }).then(function(cfg){
        setDiscord(document.getElementById('nav-discord'), cfg);
        setDiscord(document.getElementById('nav-discord-mobile'), cfg);
    }).catch(function() {
        setDiscord(document.getElementById('nav-discord'), {});
        setDiscord(document.getElementById('nav-discord-mobile'), {});
    });
})();