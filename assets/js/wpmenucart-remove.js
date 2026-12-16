// used when the plugin setting is enabled
jQuery(
	function ( $ ) {
		// Keyed by row element: EDD rows of one download share a key
		const removalTimers = new Map();

		// Removals are sent one at a time: WooCommerce saves the whole cart session at the end of each request,
		// so two concurrent removals each save a cart that still holds the other item and one comes back.
		const removalQueue    = [];
		let removalRunning    = false;
		let pendingCartData   = null;
		let pendingSettleTime = 0;

		// Every cart refresh (WooCommerce fragments, our own AJAX) replaces the cart link but not its <li>,
		// so the theme's menu link classes stored on the <li> are added back from one place.
		function restoreLinkClasses() {
			$( '.wpmenucartli[data-wpmenucart-link-classes]' ).each( function() {
				$( this ).children( 'a' ).addClass( $( this ).attr( 'data-wpmenucart-link-classes' ) );
			} );
		}

		// WooCommerce may have applied its cached fragments before this script ran, so its event is already gone.
		restoreLinkClasses();

		$( document.body ).on( 'wc_fragments_refreshed wc_fragments_loaded', restoreLinkClasses );
		// Other handlers of this event (e.g. older Pro versions) replace the cart link again, so restore after them.
		$( document ).on( 'wpmenucart_ajax_loaded', function() {
			setTimeout( restoreLinkClasses, 0 );
		} );

		$( document.body ).on(
			'click', '.wpmenucart-product-remove', function ( event ) {
				event.preventDefault();

				const $removeBtn = $( this );
				const $itemRow   = $removeBtn.closest( '.wpmenucart-submenu-item' );
				const itemKey    = $removeBtn.data( 'key' );
				const source     = $removeBtn.data( 'source' );
				const priceId    = $removeBtn.data( 'price-id' );

				if ( ! itemKey || $itemRow.hasClass( 'removing' ) ) {
					return;
				}

				$itemRow.addClass( 'removing' );

				// Rows without an undo card (e.g. the dropdown) offer nothing to wait for
				if ( ! $itemRow.find( '.wpmenucart-slideout__undo-card' ).length ) {
					queueRemoval( itemKey, $itemRow, source, 0, priceId );
					return;
				}

				// Delay actual removal to give the user time to undo
				removalTimers.set( $itemRow[ 0 ], setTimeout( function() {
					removalTimers.delete( $itemRow[ 0 ] );
					performActualRemoval( itemKey, $itemRow, source, priceId );
				}, 1700 ) );
			}
		);

		$( document.body ).on(
			'click', '.wpmenucart-undo-button', function( event ) {
				event.preventDefault();

				const $itemRow = $( this ).closest( '.wpmenucart-slideout__item' );

				clearTimeout( removalTimers.get( $itemRow[ 0 ] ) );
				removalTimers.delete( $itemRow[ 0 ] );

				resetRow( $itemRow );

				// An earlier removal may have held back its cart update while this row was pending
				applyPendingCartData();
			}
		);

		/**
		 * Return a row to its normal state after an undo or a failed removal.
		 *
		 * @param {jQuery} $itemRow The cart item row.
		 * @return {void}
		 */
		function resetRow( $itemRow ) {
			$itemRow.removeClass( 'removing collapsing collapsed' );

			// Reset inline styles set by the JS-driven collapse animation
			$itemRow.find( '.wpmenucart-slideout__undo-card' ).css( {
				transform:  '',
				opacity:    '',
				background: ''
			} );

			$itemRow.find( '.wpmenucart-slideout__undo-label' ).css( 'opacity', '' );
		}

		function animateCollapseCard( $card, onComplete ) {
			var startTime  = null;
			var duration   = 600;
			var $undoLabel = $card.find( '.wpmenucart-slideout__undo-label' );

			// Keyframes: progress, scaleY, opacity, background color
			// The dip at 55% then rebound at 72% creates the bounce effect
			var frames = [
				{ p: 0,    s: 1,    o: 1,   bg: '#ae4149' },
				{ p: 0.55, s: 0.05, o: 0.7, bg: '#c9a0a4' },
				{ p: 0.72, s: 0.22, o: 0.5, bg: '#d5d9eb' },
				{ p: 1,    s: 0,    o: 0,   bg: '#d5d9eb' }
			];

			function hexToRgb( hex ) {
				var r = parseInt( hex.slice( 1, 3 ), 16 );
				var g = parseInt( hex.slice( 3, 5 ), 16 );
				var b = parseInt( hex.slice( 5, 7 ), 16 );
				return { r: r, g: g, b: b };
			}

			function lerpColor( a, b, t ) {
				var ca = hexToRgb( a );
				var cb = hexToRgb( b );
				return 'rgb(' +
					Math.round( ca.r + ( cb.r - ca.r ) * t ) + ',' +
					Math.round( ca.g + ( cb.g - ca.g ) * t ) + ',' +
					Math.round( ca.b + ( cb.b - ca.b ) * t ) + ')';
			}

			function lerp( a, b, t ) {
				return a + ( b - a ) * t;
			}

			function getValuesAt( progress ) {
				var from, to;
				for ( var i = 0; i < frames.length - 1; i++ ) {
					if ( progress >= frames[ i ].p && progress <= frames[ i + 1 ].p ) {
						from = frames[ i ];
						to   = frames[ i + 1 ];
						break;
					}
				}
				if ( ! from ) {
					return { s: 0, o: 0, bg: '#d5d9eb' };
				}
				var span = to.p - from.p;
				var t    = span === 0 ? 1 : ( progress - from.p ) / span;
				return {
					s:  lerp( from.s, to.s, t ),
					o:  lerp( from.o, to.o, t ),
					bg: lerpColor( from.bg, to.bg, t )
				};
			}

			function step( timestamp ) {
				if ( ! startTime ) startTime = timestamp;
				var elapsed  = timestamp - startTime;
				var progress = Math.min( elapsed / duration, 1 );
				var v        = getValuesAt( progress );

				$card.css( {
					transform:  'scaleY(' + v.s + ')',
					opacity:    v.o,
					background: v.bg
				} );

				// Fade out undo content early so it's fully gone before the rebound kicks in
				if ( progress <= 0.35 ) {
					$undoLabel.css( 'opacity', 1 );
				} else if ( progress <= 0.5 ) {
					$undoLabel.css( 'opacity', 1 - ( ( progress - 0.35 ) / 0.15 ) );
				} else {
					$undoLabel.css( 'opacity', 0 );
				}

				if ( progress < 1 ) {
					requestAnimationFrame( step );
				} else {
					onComplete();
				}
			}

			requestAnimationFrame( step );
		}

		function performActualRemoval( key, $itemRow, source, priceId ) {
			const $card = $itemRow.find( '.wpmenucart-slideout__undo-card' );

			// Bail if already in progress - prevents double-firing from rapid clicks
			if ( $itemRow.hasClass( 'collapsing' ) ) {
				return;
			}

			$itemRow.addClass( 'collapsing' );

			animateCollapseCard( $card, function() {
				// Undo was clicked during the animation, after the delay had already run out
				if ( ! $itemRow.hasClass( 'removing' ) ) {
					resetRow( $itemRow );
					applyPendingCartData();
					return;
				}

				$itemRow.addClass( 'collapsed' );

				// Wait only for the CSS height collapse before swapping the DOM
				queueRemoval( key, $itemRow, source, 420, priceId );
			} );
		}

		/**
		 * Remove a row's cart item and reset the row if that fails.
		 *
		 * @param {string} key        The cart item key (WooCommerce) or download ID (EDD).
		 * @param {jQuery} $itemRow   The cart item row.
		 * @param {string} source     The template slug the remove button came from.
		 * @param {number} settleTime Milliseconds to wait before swapping the DOM, so row animations can finish.
		 * @param {number} priceId    The EDD price option of the row, if it has one.
		 * @return {void}
		 */
		function queueRemoval( key, $itemRow, source, settleTime, priceId ) {
			sendRemovalRequest( key, source, priceId ).done( function( response ) {
				if ( response && response.success && response.data ) {
					// Each response holds the cart after every earlier removal, so only the latest is kept
					pendingCartData   = response.data;
					pendingSettleTime = Math.max( pendingSettleTime, settleTime );
				} else {
					resetRow( $itemRow );
				}
			} ).fail( function() {
				resetRow( $itemRow );
			} ).always( applyPendingCartData );
		}

		/**
		 * Queue a removal request. Also used by add-ons, so that all removals share one queue.
		 *
		 * @param {string} key    The cart item key (WooCommerce) or download ID (EDD).
		 * @param {string} source  The template slug the remove button came from.
		 * @param {number} priceId The EDD price option of the row, if it has one.
		 * @return {Promise} Settles with the AJAX response of this removal.
		 */
		function sendRemovalRequest( key, source, priceId ) {
			const deferred = $.Deferred();

			removalQueue.push( { key: key, source: source, priceId: priceId, deferred: deferred } );

			if ( ! removalRunning ) {
				runNextRemoval();
			}

			return deferred.promise();
		}

		window.wpmenucartRemoveCartItem = sendRemovalRequest;

		/**
		 * Send the next queued removal, or update the cart once the queue is empty.
		 *
		 * @return {void}
		 */
		function runNextRemoval() {
			const removal = removalQueue.shift();

			if ( ! removal ) {
				removalRunning = false;
				// Deferred so the last caller's callback has recorded how long its row needs to settle
				setTimeout( applyPendingCartData, 0 );
				return;
			}

			removalRunning = true;

			const data = {
				security: wpmenucart_ajax.nonce,
				action:   'wpmenucart_ajax_remove_cart_item',
				key:      removal.key,
				source:   removal.source,
			};

			if ( undefined !== removal.priceId ) {
				data.price_id = removal.priceId;
			}

			$.ajax( {
				type:     'POST',
				url:      wpmenucart_ajax.ajaxurl,
				dataType: 'json',
				data:     data
			} ).done( function( response ) {
				// A held back update is older than this response, whoever asked for this removal
				if ( pendingCartData && response && response.success && response.data ) {
					pendingCartData = response.data;
				}
			} )
				// Before the caller's callbacks, so an error in one of them cannot stall the queue
				.always( runNextRemoval )
				.done( removal.deferred.resolve )
				.fail( removal.deferred.reject );
		}

		/**
		 * Whether any row is still on its way to removal: in its undo delay, animating, queued or being sent.
		 *
		 * @return {boolean}
		 */
		function isRemovalPending() {
			return removalRunning ||
				removalTimers.size > 0 ||
				$( '.wpmenucart-submenu-item.collapsing' ).not( '.collapsed' ).length > 0;
		}

		/**
		 * Replace the cart markup with the latest removal response.
		 *
		 * Waits until no removal is pending: re-rendering earlier would bring back rows still on their way out.
		 *
		 * @return {void}
		 */
		function applyPendingCartData() {
			if ( ! pendingCartData ) {
				return;
			}

			setTimeout( function() {
				// The last pending removal calls this again when it is done
				if ( isRemovalPending() || ! pendingCartData ) {
					return;
				}

				const data = pendingCartData;

				pendingCartData   = null;
				pendingSettleTime = 0;

				if ( data.menu_cart ) {
					$( '.wpmenucartli' ).html( data.menu_cart );
					restoreLinkClasses();
				}

				const $panel = $( '.wpmenucart-slideout .wpmenucart-slideout__panel' );

				if ( $panel.length && data.mini_cart_slideout ) {
					$panel.html( $( data.mini_cart_slideout ).find( '.wpmenucart-slideout__panel' ).html() );
				}

				$( document ).trigger( 'wpmenucart_update_cart_ajax' );
			}, pendingSettleTime );
		}
	}
);