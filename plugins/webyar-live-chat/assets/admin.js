( function ( config ) {
	var status = document.querySelector( '[data-wylc-status]' );

	function show( key ) {
		var words = config.statuses[ key ] || config.statuses.unreachable;
		status.setAttribute( 'data-tone', words[ 0 ] );
		status.querySelector( '[data-wylc-title]' ).textContent = words[ 1 ];
		status.querySelector( '[data-wylc-text]' ).textContent = words[ 2 ];
	}

	function check() {
		show( 'checking' );
		fetch( config.ajaxUrl, {
			method: 'POST',
			credentials: 'same-origin',
			body: new URLSearchParams( { action: config.action, _ajax_nonce: config.nonce } ),
		} )
			.then( function ( response ) {
				return response.json();
			} )
			.then( function ( answer ) {
				show( answer.success ? answer.data : 'unreachable' );
			} )
			.catch( function () {
				show( 'unreachable' );
			} );
	}

	if ( status && status.hasAttribute( 'data-ask' ) ) {
		check();
	}

	document.addEventListener( 'click', function ( event ) {
		var target = event.target;
		if ( target.closest( '[data-wylc-check]' ) ) {
			check();
			window.scrollTo( { top: 0 } );
			return;
		}
		var copy = target.closest( '[data-wylc-copy]' );
		if ( copy ) {
			copyText( copy.getAttribute( 'data-wylc-copy' ), function () {
				var before = copy.textContent;
				if ( before === config.copied ) {
					return;
				}
				copy.textContent = config.copied;
				setTimeout( function () {
					copy.textContent = before;
				}, 1600 );
			} );
		}
	} );

	// The clipboard API is there on https sites only.
	function copyText( text, done ) {
		if ( navigator.clipboard ) {
			navigator.clipboard.writeText( text ).then( done, function () {} );
			return;
		}
		var field = document.createElement( 'textarea' );
		field.value = text;
		document.body.appendChild( field );
		field.select();
		if ( document.execCommand( 'copy' ) ) {
			done();
		}
		field.remove();
	}

	var search = document.querySelector( '[data-wylc-search]' );
	if ( search ) {
		search.addEventListener( 'input', function () {
			var words = search.value.trim().toLocaleLowerCase();
			search
				.closest( 'fieldset' )
				.querySelectorAll( '.wylc-pages label' )
				.forEach( function ( label ) {
					label.hidden = label.textContent.toLocaleLowerCase().indexOf( words ) === -1;
				} );
		} );
		// Enter searches; it does not save the form.
		search.addEventListener( 'keydown', function ( event ) {
			if ( event.key === 'Enter' ) {
				event.preventDefault();
			}
		} );
	}
} )( window.webyarLiveChatAdmin );
