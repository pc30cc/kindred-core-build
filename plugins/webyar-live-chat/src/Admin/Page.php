<?php
namespace WebYar\LiveChat\Admin;

use WebYar\LiveChat\Brand;
use WebYar\LiveChat\Frontend;
use WebYar\LiveChat\OpenButton;
use WebYar\LiveChat\Settings;
use WebYar\LiveChat\Status;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/** The plugin's page in the WordPress admin: connect, switch, choose the pages. */
final class Page {

	const SLUG = 'webyar-live-chat';
	const AJAX = 'webyar_live_chat_check';

	/** More pages than this are chosen by address: the list would be of no use. */
	const MAX_PAGES = 300;

	/** @var string The page's hook, from add_menu_page(). */
	private $hook = '';

	public static function url(): string {
		return admin_url( 'admin.php?page=' . self::SLUG );
	}

	public function register(): void {
		add_action( 'admin_menu', array( $this, 'menu' ) );
		add_action( 'admin_init', array( $this, 'init' ) );
		add_action( 'admin_enqueue_scripts', array( $this, 'assets' ) );
		add_action( 'wp_ajax_' . self::AJAX, array( $this, 'check' ) );
	}

	public function menu(): void {
		$icon = sprintf(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="%s"><path fill="black" fill-rule="evenodd" d="%s"/></svg>',
			Brand::MARK_VIEWBOX,
			Brand::MARK_PATH
		);
		$this->hook = (string) add_menu_page(
			__( 'WebYar Live Chat', 'webyar-live-chat' ),
			__( 'WebYar', 'webyar-live-chat' ),
			'manage_options',
			self::SLUG,
			array( $this, 'render' ),
			'data:image/svg+xml;base64,' . base64_encode( $icon ), // phpcs:ignore WordPress.PHP.DiscouragedPHPFunctions.obfuscation_base64_encode -- the form WordPress takes a menu icon in.
			58
		);
	}

	public function init(): void {
		register_setting(
			Settings::GROUP,
			Settings::OPTION,
			array(
				'type'              => 'array',
				'sanitize_callback' => array( Settings::class, 'sanitize' ),
			)
		);
		wp_add_privacy_policy_content(
			__( 'WebYar Live Chat', 'webyar-live-chat' ),
			'<p>' . esc_html(
				sprintf(
					/* translators: %s: address of the service. */
					__( 'This site shows a live chat provided by WebYar (%s). When you open a page with the chat, your browser connects to WebYar, which receives your IP address, your browser and the page you are on, and keeps what you write in the chat so that we can answer you.', 'webyar-live-chat' ),
					Brand::SITE_URL
				)
			) . '</p><p>' . esc_html__( 'The chat keeps an identifier in a cookie, or in your browser’s storage, for up to one year, so that it recognizes you when you come back. If you are signed in to this site, your name and email may be sent with your first message.', 'webyar-live-chat' ) . '</p>'
		);

		if ( get_transient( 'webyar_live_chat_welcome' ) ) {
			delete_transient( 'webyar_live_chat_welcome' );
			$many = isset( $_GET['activate-multi'] ); // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- only its presence is read.
			if ( ! $many && ! wp_doing_ajax() && ! is_network_admin() && current_user_can( 'manage_options' ) ) {
				wp_safe_redirect( self::url() );
				exit;
			}
		}
	}

	/** @param mixed $hook The admin page being shown. */
	public function assets( $hook ): void {
		if ( $hook !== $this->hook || '' === $this->hook ) {
			return;
		}
		wp_enqueue_style( 'webyar-live-chat-brand', WEBYAR_LIVE_CHAT_URL . 'assets/brand.css', array(), WEBYAR_LIVE_CHAT_VERSION );
		wp_enqueue_style( 'webyar-live-chat-admin', WEBYAR_LIVE_CHAT_URL . 'assets/admin.css', array( 'webyar-live-chat-brand' ), WEBYAR_LIVE_CHAT_VERSION );
		wp_enqueue_script( 'webyar-live-chat-admin', WEBYAR_LIVE_CHAT_URL . 'assets/admin.js', array(), WEBYAR_LIVE_CHAT_VERSION, true );
		wp_localize_script(
			'webyar-live-chat-admin',
			'webyarLiveChatAdmin',
			array(
				'ajaxUrl'  => admin_url( 'admin-ajax.php' ),
				'action'   => self::AJAX,
				'nonce'    => wp_create_nonce( self::AJAX ),
				'statuses' => self::statuses(),
				'copied'   => __( 'Copied', 'webyar-live-chat' ),
			)
		);
	}

	public function check(): void {
		check_ajax_referer( self::AJAX );
		if ( ! current_user_can( 'manage_options' ) || '' === Settings::get()['workspace_id'] ) {
			wp_send_json_error( null, 403 );
		}
		$known = self::known_status( Settings::get() );
		wp_send_json_success( '' !== $known ? $known : Status::check() );
	}

	/** What this site's own settings already answer; '' when the service has to be asked. */
	private static function known_status( array $settings ): string {
		if ( Frontend::store_plugin_shows_chat() ) {
			return '';
		}
		if ( ! $settings['enabled'] ) {
			return 'paused';
		}
		return 'only' === $settings['scope'] && ! $settings['kinds'] && ! $settings['pages'] && '' === $settings['paths'] ? 'nowhere' : '';
	}

	/** What each answer of Status means to the site's owner: [ tone, title, text ]. */
	private static function statuses(): array {
		return array(
			'checking'    => array( 'wait', __( 'Checking the connection…', 'webyar-live-chat' ), __( 'This takes a few seconds.', 'webyar-live-chat' ) ),
			'paused'      => array( 'off', __( 'The chat is off on this site', 'webyar-live-chat' ), __( 'Visitors do not see it. Your workspace stays connected.', 'webyar-live-chat' ) ),
			'nowhere'     => array( 'warn', __( 'No page is chosen yet', 'webyar-live-chat' ), __( 'The chat appears only on the pages you choose, so for now it appears nowhere. Choose them below, or pick “Every page”.', 'webyar-live-chat' ) ),
			'no_chat'     => array( 'warn', __( 'Live chat is switched off in WebYar', 'webyar-live-chat' ), __( 'Visitors cannot write to you. Switch live chat on under Widget → Behavior in your WebYar panel and make sure your plan includes it, then check again.', 'webyar-live-chat' ) ),
			'ok'          => array( 'ok', __( 'The chat is live on your site', 'webyar-live-chat' ), __( 'Visitors can write to you now. Their messages arrive in your WebYar inbox.', 'webyar-live-chat' ) ),
			'not_found'   => array( 'bad', __( 'This workspace was not found', 'webyar-live-chat' ), __( 'Copy the workspace ID again from Settings → Setup & Integrations in your WebYar panel.', 'webyar-live-chat' ) ),
			'off'         => array( 'warn', __( 'The chat is switched off in WebYar', 'webyar-live-chat' ), __( 'Switch it on from the Widget page of your WebYar panel, then check again.', 'webyar-live-chat' ) ),
			'domain'      => array(
				'warn',
				__( 'This website is not on the list of allowed domains', 'webyar-live-chat' ),
				/* translators: %s: this site's domain. */
				sprintf( __( 'Add %s to the allowed domains on the Widget page of your WebYar panel, then check again.', 'webyar-live-chat' ), (string) wp_parse_url( home_url(), PHP_URL_HOST ) ),
			),
			'unreachable' => array( 'warn', __( 'Your server could not reach WebYar', 'webyar-live-chat' ), __( 'The chat may still work, because it loads in your visitors’ browsers. Open your site to see it, or check again in a moment.', 'webyar-live-chat' ) ),
		);
	}

	public function render(): void {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}
		$settings  = Settings::get();
		$connected = '' !== $settings['workspace_id'];
		?>
		<div class="wrap wylc">
			<h1 class="screen-reader-text"><?php esc_html_e( 'WebYar Live Chat', 'webyar-live-chat' ); ?></h1>
			<hr class="wp-header-end">
			<?php settings_errors(); ?>

			<header class="wylc-hero">
				<div class="wylc-hero__text">
					<p class="wylc-brand">
						<img src="<?php echo esc_url( WEBYAR_LIVE_CHAT_URL . 'assets/icon-256x256.png' ); ?>" alt="" width="44" height="44">
						<span><?php esc_html_e( 'WebYar Live Chat', 'webyar-live-chat' ); ?></span>
					</p>
					<?php
					if ( $connected ) {
						$this->status_card( $settings );
					} else {
						$this->welcome();
					}
					?>
				</div>
				<?php $this->picture(); ?>
			</header>

			<?php
			if ( $connected ) {
				$this->connected( $settings );
			} else {
				$this->steps();
			}
			?>
		</div>
		<?php
	}

	/** Opens a form that saves one part of the settings. */
	private static function form( string $part, string $css_class = '' ): void {
		printf( '<form method="post" action="%s" class="%s">', esc_url( admin_url( 'options.php' ) ), esc_attr( $css_class ) );
		settings_fields( Settings::GROUP );
		printf( '<input type="hidden" name="%s[part]" value="%s">', esc_attr( Settings::OPTION ), esc_attr( $part ) );
	}

	private static function name( string $field ): string {
		return Settings::OPTION . '[' . $field . ']';
	}

	private static function panel_url( string $path ): string {
		return Frontend::app_url() . $path;
	}

	private function welcome(): void {
		?>
		<h2 class="wylc-title"><?php esc_html_e( 'Talk to your visitors while they are on your site', 'webyar-live-chat' ); ?></h2>
		<p class="wylc-lead"><?php esc_html_e( 'Connect your workspace once, and the chat appears on every page. No code, no theme editing.', 'webyar-live-chat' ); ?></p>
		<?php self::form( 'connect', 'wylc-connect' ); ?>
			<label for="wylc-id"><?php esc_html_e( 'Workspace ID or install code', 'webyar-live-chat' ); ?></label>
			<div class="wylc-connect__row">
				<input type="text" id="wylc-id" name="<?php echo esc_attr( self::name( 'workspace_id' ) ); ?>" placeholder="00000000-0000-0000-0000-000000000000" dir="ltr" autocomplete="off" spellcheck="false" required>
				<button type="submit" class="wylc-btn wylc-btn--main"><?php esc_html_e( 'Connect', 'webyar-live-chat' ); ?></button>
			</div>
		</form>
		<?php
	}

	private function steps(): void {
		$steps = array(
			array(
				__( 'Open your workspace', 'webyar-live-chat' ),
				__( 'Sign in to WebYar, or create an account if you do not have one yet.', 'webyar-live-chat' ),
				__( 'Create an account', 'webyar-live-chat' ),
				self::panel_url( '/auth/signup' ),
			),
			array(
				__( 'Copy the workspace ID', 'webyar-live-chat' ),
				__( 'It is at the top of Settings → Setup & Integrations.', 'webyar-live-chat' ),
				__( 'Open that page', 'webyar-live-chat' ),
				self::panel_url( '/app/settings/integrations' ),
			),
			array(
				__( 'Paste it here', 'webyar-live-chat' ),
				__( 'Put it in the box above and press Connect. The chat is on your site right away.', 'webyar-live-chat' ),
				'',
				'',
			),
		);
		echo '<ol class="wylc-steps">';
		foreach ( $steps as $step ) {
			echo '<li class="wylc-card"><h3>' . esc_html( $step[0] ) . '</h3><p>' . esc_html( $step[1] ) . '</p>';
			if ( '' !== $step[2] ) {
				self::outside_link( $step[3], $step[2] );
			}
			echo '</li>';
		}
		echo '</ol>';
	}

	private static function outside_link( string $url, string $text, string $css_class = 'wylc-link' ): void {
		printf(
			'<a class="%s" href="%s" target="_blank" rel="noopener">%s<span class="screen-reader-text"> %s</span></a>',
			esc_attr( $css_class ),
			esc_url( $url ),
			esc_html( $text ),
			esc_html__( '(opens in a new tab)', 'webyar-live-chat' )
		);
	}

	private function status_card( array $settings ): void {
		$known    = self::known_status( $settings );
		$key      = '' !== $known ? $known : Status::last();
		$statuses = self::statuses();
		$ask      = ! isset( $statuses[ $key ] );
		$status   = $statuses[ $ask ? 'checking' : $key ];
		?>
		<div class="wylc-status" data-wylc-status data-tone="<?php echo esc_attr( $status[0] ); ?>"<?php echo $ask ? ' data-ask' : ''; ?> role="status">
			<span class="wylc-status__dot" aria-hidden="true"></span>
			<div>
				<h2 class="wylc-title" data-wylc-title><?php echo esc_html( $status[1] ); ?></h2>
				<p class="wylc-lead" data-wylc-text><?php echo esc_html( $status[2] ); ?></p>
			</div>
		</div>
		<div class="wylc-actions">
			<?php self::outside_link( home_url( '/' ), __( 'See it on your site', 'webyar-live-chat' ), 'wylc-btn wylc-btn--main' ); ?>
			<?php self::outside_link( self::panel_url( '/app/inbox' ), __( 'Open the inbox', 'webyar-live-chat' ), 'wylc-btn' ); ?>
			<?php if ( ! Frontend::store_plugin_shows_chat() ) : ?>
			<?php self::form( 'power' ); ?>
				<input type="hidden" name="<?php echo esc_attr( self::name( 'enabled' ) ); ?>" value="<?php echo $settings['enabled'] ? '' : '1'; ?>">
				<button type="submit" class="wylc-btn"><?php echo esc_html( $settings['enabled'] ? __( 'Switch off', 'webyar-live-chat' ) : __( 'Switch on', 'webyar-live-chat' ) ); ?></button>
			</form>
			<?php endif; ?>
		</div>
		<?php
	}

	/** A site with the chat in its corner. Decoration only. */
	private function picture(): void {
		?>
		<div class="wylc-picture" aria-hidden="true">
			<div class="wylc-site">
				<div class="wylc-site__bar"><i></i><i></i><i></i><b dir="ltr"><?php echo esc_html( (string) wp_parse_url( home_url(), PHP_URL_HOST ) ); ?></b></div>
				<div class="wylc-site__page"><i></i><i></i><i></i><span></span><span></span></div>
			</div>
			<div class="wylc-chat">
				<div class="wylc-chat__head"><img src="<?php echo esc_url( WEBYAR_LIVE_CHAT_URL . 'assets/icon-256x256.png' ); ?>" alt="" width="26" height="26"><b><?php echo esc_html( get_bloginfo( 'name' ) ); ?></b></div>
				<p class="wylc-chat__in"><?php esc_html_e( 'Hello! How can we help?', 'webyar-live-chat' ); ?></p>
				<p class="wylc-chat__out"><?php esc_html_e( 'Do you ship to my city?', 'webyar-live-chat' ); ?></p>
				<p class="wylc-chat__in wylc-chat__typing"><i></i><i></i><i></i></p>
			</div>
			<div class="wylc-launcher"><svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M12 3c5 0 9 3.4 9 7.7s-4 7.7-9 7.7c-.9 0-1.8-.1-2.6-.3L5 20.6l.7-3.7C4 15.4 3 13.2 3 10.7 3 6.4 7 3 12 3Z"/></svg></div>
		</div>
		<?php
	}

	private function connected( array $settings ): void {
		if ( Frontend::store_plugin_shows_chat() ) {
			echo '<p class="wylc-note">' . esc_html__( 'Your store’s WebYar for WooCommerce plugin already shows the chat and tells it which customer is signed in, so it keeps doing that on every page. To switch the chat off or choose its pages here, first switch the chat off in that plugin.', 'webyar-live-chat' ) . '</p>';
		}
		?>
		<div class="wylc-grid">
			<section class="wylc-card" aria-labelledby="wylc-where">
				<?php self::heading( 'visibility', __( 'Where the chat appears', 'webyar-live-chat' ), 'wylc-where' ); ?>
				<?php $this->display_form( $settings ); ?>
			</section>
			<div class="wylc-side">
				<section class="wylc-card">
					<?php self::heading( 'art', __( 'Look and behavior', 'webyar-live-chat' ) ); ?>
					<p><?php esc_html_e( 'Color, position, texts, working hours and the AI agent are set in your WebYar panel, and change on your site by themselves.', 'webyar-live-chat' ); ?></p>
					<?php self::outside_link( self::panel_url( '/app/widget' ), __( 'Customize the chat', 'webyar-live-chat' ) ); ?>
				</section>
				<section class="wylc-card">
					<?php self::heading( 'admin-links', __( 'Open the chat from anywhere', 'webyar-live-chat' ) ); ?>
					<p><?php esc_html_e( 'Link a menu item, an image or a button to this address:', 'webyar-live-chat' ); ?></p>
					<?php $this->copy_line( Frontend::HASH ); ?>
					<p><?php esc_html_e( 'Or add the “WebYar chat button” block, or this shortcode:', 'webyar-live-chat' ); ?></p>
					<?php $this->copy_line( sprintf( '[%s label="%s"]', OpenButton::SHORTCODE, __( 'Chat with us', 'webyar-live-chat' ) ) ); ?>
				</section>
				<section class="wylc-card">
					<?php self::heading( 'admin-plugins', __( 'Connected workspace', 'webyar-live-chat' ) ); ?>
					<p><code dir="ltr"><?php echo esc_html( $settings['workspace_id'] ); ?></code></p>
					<div class="wylc-actions">
						<?php if ( 'paused' !== self::known_status( $settings ) ) : ?>
							<button type="button" class="wylc-link" data-wylc-check><?php esc_html_e( 'Check again', 'webyar-live-chat' ); ?></button>
						<?php endif; ?>
						<?php self::form( 'disconnect' ); ?>
							<button type="submit" class="wylc-link wylc-link--quiet"><?php esc_html_e( 'Disconnect', 'webyar-live-chat' ); ?></button>
						</form>
					</div>
				</section>
			</div>
		</div>
		<?php
	}

	/** A card's title, with one of WordPress's own icons. */
	private static function heading( string $icon, string $text, string $id = '' ): void {
		printf(
			'<h3%s><span class="dashicons dashicons-%s" aria-hidden="true"></span>%s</h3>',
			'' !== $id ? ' id="' . esc_attr( $id ) . '"' : '',
			esc_attr( $icon ),
			esc_html( $text )
		);
	}

	private function copy_line( string $text ): void {
		printf(
			'<p class="wylc-copy"><code dir="auto">%1$s</code><button type="button" class="wylc-link" data-wylc-copy="%2$s">%3$s</button></p>',
			esc_html( $text ),
			esc_attr( $text ),
			esc_html__( 'Copy', 'webyar-live-chat' )
		);
	}

	private function display_form( array $settings ): void {
		$scopes = array(
			'all'    => __( 'Every page', 'webyar-live-chat' ),
			'only'   => __( 'Only these pages', 'webyar-live-chat' ),
			'except' => __( 'Every page except these', 'webyar-live-chat' ),
		);
		$kinds  = array(
			'front' => __( 'Home page', 'webyar-live-chat' ),
			'posts' => __( 'Blog and its posts', 'webyar-live-chat' ),
		);
		if ( class_exists( 'WooCommerce' ) ) {
			$kinds['shop']     = __( 'Shop and products', 'webyar-live-chat' );
			$kinds['checkout'] = __( 'Cart, checkout and account', 'webyar-live-chat' );
		}
		self::form( 'display' );
		?>
			<fieldset class="wylc-scopes">
				<legend class="screen-reader-text"><?php esc_html_e( 'Where the chat appears', 'webyar-live-chat' ); ?></legend>
				<?php foreach ( $scopes as $value => $label ) : ?>
					<label><input type="radio" name="<?php echo esc_attr( self::name( 'scope' ) ); ?>" value="<?php echo esc_attr( $value ); ?>" <?php checked( $settings['scope'], $value ); ?>><span><?php echo esc_html( $label ); ?></span><i class="wylc-mini" data-scope="<?php echo esc_attr( $value ); ?>" aria-hidden="true"><i></i><i></i><i></i></i></label>
				<?php endforeach; ?>
			</fieldset>

			<div class="wylc-choice">
				<fieldset>
					<legend><?php esc_html_e( 'Kinds of page', 'webyar-live-chat' ); ?></legend>
					<div class="wylc-chips">
						<?php foreach ( $kinds as $value => $label ) : ?>
							<label><input type="checkbox" name="<?php echo esc_attr( self::name( 'kinds' ) ); ?>[]" value="<?php echo esc_attr( $value ); ?>" <?php checked( in_array( $value, $settings['kinds'], true ) ); ?>><span><?php echo esc_html( $label ); ?></span></label>
						<?php endforeach; ?>
					</div>
				</fieldset>
				<?php
				// A kind that is hidden now (WooCommerce is off) stays chosen.
				foreach ( array_diff( $settings['kinds'], array_keys( $kinds ) ) as $value ) {
					printf( '<input type="hidden" name="%s[]" value="%s">', esc_attr( self::name( 'kinds' ) ), esc_attr( $value ) );
				}
				$this->page_list( $settings['pages'] );
				?>
				<label for="wylc-paths" class="wylc-label"><?php esc_html_e( 'Other addresses, one a line', 'webyar-live-chat' ); ?></label>
				<textarea id="wylc-paths" name="<?php echo esc_attr( self::name( 'paths' ) ); ?>" rows="3" dir="ltr" placeholder="/landing/*" aria-describedby="wylc-paths-help"><?php echo esc_textarea( $settings['paths'] ); ?></textarea>
				<p class="wylc-help" id="wylc-paths-help"><?php esc_html_e( 'A star stands for anything: /landing/* is the landing page and everything under it.', 'webyar-live-chat' ); ?></p>
			</div>

			<div class="wylc-switches">
				<?php
				$this->toggle( 'hide_staff', $settings['hide_staff'], __( 'Hide the chat from your own team', 'webyar-live-chat' ), __( 'Signed-in users who can edit posts do not see it, so your visits do not count as visitors.', 'webyar-live-chat' ) );
				$this->toggle( 'fill_visitor', $settings['fill_visitor'], __( 'Fill in the name and email of signed-in users', 'webyar-live-chat' ), __( 'They are sent to WebYar with the user’s first message. Leave this off if your cache plugin also stores pages for signed-in users.', 'webyar-live-chat' ) );
				?>
			</div>
			<button type="submit" class="wylc-btn wylc-btn--main"><?php esc_html_e( 'Save changes', 'webyar-live-chat' ); ?></button>
		</form>
		<?php
	}

	private function page_list( array $chosen ): void {
		$pages = get_pages(
			array(
				'number'      => self::MAX_PAGES,
				'sort_column' => 'post_title',
			)
		);
		$pages = is_array( $pages ) ? $pages : array();
		$shown = wp_list_pluck( $pages, 'ID' );
		// Chosen pages the list does not hold (a draft, or past the limit) stay chosen.
		foreach ( array_diff( $chosen, $shown ) as $id ) {
			printf( '<input type="hidden" name="%s[]" value="%d">', esc_attr( self::name( 'pages' ) ), absint( $id ) );
		}
		if ( ! $pages ) {
			return;
		}
		?>
		<fieldset>
			<legend><?php esc_html_e( 'Pages', 'webyar-live-chat' ); ?></legend>
			<?php if ( count( $pages ) > 8 ) : ?>
				<input type="search" class="wylc-search" data-wylc-search placeholder="<?php esc_attr_e( 'Search pages', 'webyar-live-chat' ); ?>" aria-label="<?php esc_attr_e( 'Search pages', 'webyar-live-chat' ); ?>">
			<?php endif; ?>
			<div class="wylc-pages">
				<?php foreach ( $pages as $page ) : ?>
					<label><input type="checkbox" name="<?php echo esc_attr( self::name( 'pages' ) ); ?>[]" value="<?php echo absint( $page->ID ); ?>" <?php checked( in_array( (int) $page->ID, $chosen, true ) ); ?>><span><?php echo esc_html( '' !== $page->post_title ? $page->post_title : '#' . $page->ID ); ?></span></label>
				<?php endforeach; ?>
			</div>
		</fieldset>
		<?php
	}

	private function toggle( string $field, bool $on, string $label, string $help ): void {
		printf(
			'<label class="wylc-switch"><input type="checkbox" role="switch" name="%s" value="1" %s aria-describedby="wylc-%s-help"><i aria-hidden="true"></i><span><b>%s</b><small id="wylc-%s-help">%s</small></span></label>',
			esc_attr( self::name( $field ) ),
			checked( $on, true, false ),
			esc_attr( $field ),
			esc_html( $label ),
			esc_attr( $field ),
			esc_html( $help )
		);
	}
}
