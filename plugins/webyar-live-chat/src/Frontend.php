<?php
namespace WebYar\LiveChat;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Puts the chat on the site: the loader every install code uses, with the same
 * values (`window.__gs_id`, `window.__gs_api_base` and their data attributes),
 * loaded without holding up the page.
 */
final class Frontend {

	const HANDLE = 'webyar-live-chat';

	/** A link to this opens the chat; so does an address that ends with it. */
	const HASH = '#webyar-chat';

	public function register(): void {
		add_action( 'wp_enqueue_scripts', array( $this, 'enqueue' ) );
	}

	/** Whether this page shows the chat. */
	public static function is_shown(): bool {
		$settings = Settings::get();
		$chosen   = $settings['enabled']
			&& ! ( $settings['hide_staff'] && current_user_can( 'edit_posts' ) )
			&& PageRules::allows( $settings );
		$shown    = '' !== $settings['workspace_id']
			&& ! self::is_editing()
			&& ( $chosen || self::store_plugin_shows_chat() );
		/**
		 * The last word on whether this page shows the chat.
		 *
		 * @param bool $shown What the settings say.
		 */
		return (bool) apply_filters( 'webyar_live_chat_show', $shown );
	}

	/** A page being built or previewed inside an editor, or an AMP page, where no script of ours may run. */
	private static function is_editing(): bool {
		if ( is_customize_preview() || is_embed() ) {
			return true;
		}
		if ( function_exists( 'amp_is_request' ) && amp_is_request() ) {
			return true;
		}
		foreach ( array( 'elementor-preview', 'et_fb', 'fl_builder', 'vc_editable', 'bricks', 'ct_builder', 'brizy-edit-iframe' ) as $flag ) {
			if ( isset( $_GET[ $flag ] ) ) { // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- only its presence is read.
				return true;
			}
		}
		return false;
	}

	/**
	 * Our WooCommerce plugin, connected with its chat on, adds this loader
	 * itself and tells it which customer is signed in. Then it does so alone.
	 */
	public static function store_plugin_shows_chat(): bool {
		$store = '\WebYar\WooCommerce\Auth\CredentialStore';
		if ( ! class_exists( 'WooCommerce' ) || ! class_exists( $store ) ) {
			return false;
		}
		// Up to 1.2.6 it had get() alone.
		$credential = method_exists( $store, 'stored' ) ? $store::stored() : $store::get();
		if ( null === $credential ) {
			return false;
		}
		$settings = get_option( 'webyar_wc_settings', array( 'auto_widget' => true ) );
		return ! empty( $settings['auto_widget'] );
	}

	public static function app_url(): string {
		/**
		 * The panel's address, which also serves the chat's files (self-hosted installs).
		 *
		 * @param string $url An https address.
		 */
		return untrailingslashit( esc_url_raw( (string) apply_filters( 'webyar_live_chat_app_url', Brand::APP_URL ), array( 'https' ) ) );
	}

	public static function api_url(): string {
		/**
		 * The API's address (self-hosted installs).
		 *
		 * @param string $url An https address.
		 */
		return untrailingslashit( esc_url_raw( (string) apply_filters( 'webyar_live_chat_api_url', Brand::API_URL ), array( 'https' ) ) );
	}

	public function enqueue(): void {
		if ( ! self::is_shown() ) {
			return;
		}
		$settings = Settings::get();
		$script   = 'window.__gs=window.__gs||[];';
		if ( $settings['fill_visitor'] && is_user_logged_in() ) {
			$user    = wp_get_current_user();
			$script .= sprintf(
				'window.__gs.push(["identify",%s]);',
				self::json(
					array(
						'name'  => $user->display_name,
						'email' => $user->user_email,
					)
				)
			);
		}
		$script .= sprintf(
			'(function(h){function o(){window.__gs.push(["open"])}' .
			'document.addEventListener("click",function(e){var t=e.target&&e.target.closest&&e.target.closest("a[href]");' .
			'if(t&&t.getAttribute("href").slice(-h.length)===h){e.preventDefault();o()}});' .
			'if(location.hash===h)o()})(%s);',
			self::json( self::HASH )
		);

		if ( ! self::store_plugin_shows_chat() ) {
			$script .= self::loader( $settings['workspace_id'] );
		}

		// No file of its own: the links that open the chat, and the install code.
		wp_register_script( self::HANDLE, false, array(), WEBYAR_LIVE_CHAT_VERSION, true );
		wp_add_inline_script( self::HANDLE, $script );
		wp_enqueue_script( self::HANDLE );
	}

	/**
	 * The install code of the panel (src/lib/widgetEmbed.ts), guards included:
	 * where one pasted in the theme, or our store plugin under any version or
	 * name, has already added the chat, this adds nothing and changes nothing.
	 */
	private static function loader( string $workspace_id ): string {
		return sprintf(
			'(function(w,d,id,app,api){' .
			'if(w.__gs_loaded||w.__gs_loader_injected||d.getElementById("gs-widget-loader"))return;' .
			'w.__gs_loader_injected=true;w.__gs_id=id;w.__gs_api_base=api;' .
			'var s=d.createElement("script");s.id="gs-widget-loader";s.async=true;s.src=app+"/widget/loader.js";' .
			's.setAttribute("data-workspace-id",id);s.setAttribute("data-api-base",api);s.setAttribute("data-asset-base",app);' .
			'd.head.appendChild(s)})(window,document,%s,%s,%s);',
			self::json( $workspace_id ),
			self::json( self::app_url() ),
			self::json( self::api_url() )
		);
	}

	/** @param mixed $value Text or a list of texts. */
	private static function json( $value ): string {
		return (string) wp_json_encode( $value, JSON_HEX_TAG | JSON_HEX_AMP | JSON_UNESCAPED_SLASHES );
	}
}
