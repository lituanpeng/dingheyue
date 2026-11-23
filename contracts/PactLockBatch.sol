// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title PactLockBatch
/// @notice A payee prefunds a listing. A payer can purchase multiple units and settle them by confirming receipt.
/// @dev Delivery is off-chain. An accepted purchase stays locked until its payer confirms receipt.
contract PactLockBatch is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Listing {
        address payee;
        bool closed;
        address asset;
        uint256 paymentAmount;
        uint256 payerDeposit;
        uint256 payeeDeposit;
        uint256 quantity;
        // Unsold units. Once closed, this records the quantity withdrawn from sale.
        uint256 remainingQuantity;
        uint256 refundClaimable;
    }

    struct Purchase {
        uint256 listingId;
        address payer;
        bool settled;
        bool payerClaimed;
        uint256 quantity;
    }

    mapping(uint256 => Listing) private _listings;
    mapping(uint256 => Purchase) private _purchases;
    mapping(uint256 => uint256) private _payeeClaimable;
    uint256 public listingCount;
    uint256 public purchaseCount;

    /// @notice Unsold deposits, locked purchases, and unclaimed funds, summed per asset.
    mapping(address => uint256) public totalLiability;

    error UnknownListing(uint256 listingId);
    error UnknownPurchase(uint256 purchaseId);
    error InvalidQuantity();
    error InvalidDeposits();
    error FundingOverflow();
    error InvalidAsset(address asset);
    error Unauthorized(address caller);
    error SelfPurchase();
    error ListingClosed(uint256 listingId);
    error InsufficientStock(uint256 listingId, uint256 available, uint256 requested);
    error AlreadySettled(uint256 purchaseId);
    error NothingToClaim();
    error InvalidRecipient(address recipient);
    error IncorrectNativeValue(uint256 expected, uint256 actual);
    error UnsupportedTransfer(address asset);
    error InsolventAsset(address asset);
    error NativeTransferFailed(address recipient);

    event ListingCreated(
        uint256 indexed listingId,
        address indexed payee,
        address indexed asset,
        uint256 quantity,
        uint256 paymentAmount,
        uint256 payerDeposit,
        uint256 payeeDeposit
    );
    event PurchaseCreated(uint256 indexed purchaseId, address indexed payer, address indexed payee, uint256 listingId, uint256 quantity);
    event ListingClosedForSale(uint256 indexed listingId, address indexed payee, uint256 unsoldQuantity, uint256 refund);
    event PurchaseSettled(uint256 indexed purchaseId, uint256 payerAmount, uint256 payeeAmount);
    event PurchaseFundsClaimed(uint256 indexed purchaseId, address indexed participant, address indexed recipient, uint256 amount);
    event BatchFundsClaimed(uint256 indexed listingId, address indexed payee, address indexed recipient, uint256 amount);
    event ListingRefundClaimed(uint256 indexed listingId, address indexed payee, address indexed recipient, uint256 amount);

    /// @notice Publishes identical units and collects all payee deposits in one transfer.
    /// @param asset Shared asset of the listing. Zero denotes native currency.
    /// @param quantity Number of units available for purchase.
    /// @param paymentAmount Price per unit, in the asset's smallest unit. May be zero.
    /// @param payerDeposit Positive deposit per unit owed by the payer.
    /// @param payeeDeposit Positive deposit per unit owed by the payee.
    /// @return listingId Listing ID, also available in ListingCreated after the transaction succeeds.
    function createListing(address asset, uint256 quantity, uint256 paymentAmount, uint256 payerDeposit, uint256 payeeDeposit)
        external payable nonReentrant returns (uint256 listingId)
    {
        if (quantity == 0) revert InvalidQuantity();
        if (payerDeposit == 0 || payeeDeposit == 0) revert InvalidDeposits();
        if (asset != address(0) && (asset == address(this) || asset.code.length == 0)) revert InvalidAsset(asset);

        // Reject terms that could never be fully funded for a single unit.
        uint256 max = type(uint256).max;
        if (paymentAmount > max - payerDeposit || paymentAmount + payerDeposit > max - payeeDeposit ||
            quantity > max / payeeDeposit) revert FundingOverflow();
        uint256 deposit = quantity * payeeDeposit;
        listingId = ++listingCount;
        _listings[listingId] = Listing({
            payee: msg.sender,
            closed: false,
            asset: asset,
            paymentAmount: paymentAmount,
            payerDeposit: payerDeposit,
            payeeDeposit: payeeDeposit,
            quantity: quantity,
            remainingQuantity: quantity,
            refundClaimable: 0
        });
        _collect(asset, deposit);
        emit ListingCreated(listingId, msg.sender, asset, quantity, paymentAmount, payerDeposit, payeeDeposit);
    }

    /// @notice Purchases the requested units as one order and locks both parties' funds.
    /// @dev The listing's immutable terms also apply to every purchase referencing it.
    /// @param listingId Listing to purchase from.
    /// @param quantity Number of units included in this purchase.
    /// @return purchaseId Purchase ID, also available in PurchaseCreated after the transaction succeeds.
    function buy(uint256 listingId, uint256 quantity) external payable nonReentrant returns (uint256 purchaseId) {
        Listing storage listing = _getListing(listingId);
        if (listing.closed) revert ListingClosed(listingId);
        if (quantity == 0) revert InvalidQuantity();
        if (quantity > listing.remainingQuantity) revert InsufficientStock(listingId, listing.remainingQuantity, quantity);
        if (msg.sender == listing.payee) revert SelfPurchase();

        uint256 payerFundingPerUnit = listing.paymentAmount + listing.payerDeposit;
        if (quantity > type(uint256).max / (payerFundingPerUnit + listing.payeeDeposit)) revert FundingOverflow();
        listing.remainingQuantity -= quantity;
        purchaseId = ++purchaseCount;
        _purchases[purchaseId] = Purchase(listingId, msg.sender, false, false, quantity);
        _collect(listing.asset, quantity * payerFundingPerUnit);
        emit PurchaseCreated(purchaseId, msg.sender, listing.payee, listingId, quantity);
    }

    /// @notice The payee permanently closes a listing and can reclaim its unsold deposits.
    /// @dev Already accepted purchases keep all their funds and can still settle.
    /// @param listingId Listing to close.
    function closeListing(uint256 listingId) external nonReentrant {
        Listing storage listing = _getListing(listingId);
        if (msg.sender != listing.payee) revert Unauthorized(msg.sender);
        if (listing.closed) revert ListingClosed(listingId);

        listing.closed = true;
        uint256 refund = listing.remainingQuantity * listing.payeeDeposit;
        listing.refundClaimable = refund;
        emit ListingClosedForSale(listingId, msg.sender, listing.remainingQuantity, refund);
    }

    /// @notice The payer confirms receipt and irrevocably settles one purchase.
    /// @dev Settles every unit in the purchase and adds the payee's payout to the listing balance.
    /// @param purchaseId Purchase to settle.
    function confirmReceipt(uint256 purchaseId) external nonReentrant {
        Purchase storage purchase = _getPurchase(purchaseId);
        if (msg.sender != purchase.payer) revert Unauthorized(msg.sender);
        if (purchase.settled) revert AlreadySettled(purchaseId);

        purchase.settled = true;
        Listing storage listing = _listings[purchase.listingId];
        uint256 payeeAmount = purchase.quantity * (listing.paymentAmount + listing.payeeDeposit);
        _payeeClaimable[purchase.listingId] += payeeAmount;
        emit PurchaseSettled(purchaseId, purchase.quantity * listing.payerDeposit, payeeAmount);
    }

    /// @notice Returns the payer's deposit from one settled purchase.
    /// @param purchaseId Purchase whose deposit is being claimed.
    /// @param recipient Recipient of the deposit, selected by the payer.
    function claim(uint256 purchaseId, address payable recipient) external nonReentrant {
        Purchase storage purchase = _getPurchase(purchaseId);
        if (msg.sender != purchase.payer) revert Unauthorized(msg.sender);
        if (!purchase.settled || purchase.payerClaimed) revert NothingToClaim();
        Listing storage listing = _listings[purchase.listingId];
        uint256 amount = purchase.quantity * listing.payerDeposit;

        purchase.payerClaimed = true;
        _withdraw(listing.asset, recipient, amount);
        emit PurchaseFundsClaimed(purchaseId, msg.sender, recipient, amount);
    }

    /// @notice The payee claims all accumulated proceeds and deposits from settled purchases in one listing.
    /// @param listingId Listing whose settled balance is being claimed.
    /// @param recipient Recipient of the payout, selected by the payee.
    function claimBatch(uint256 listingId, address payable recipient) external nonReentrant {
        Listing storage listing = _getListing(listingId);
        if (msg.sender != listing.payee) revert Unauthorized(msg.sender);
        uint256 amount = _payeeClaimable[listingId];
        if (amount == 0) revert NothingToClaim();

        delete _payeeClaimable[listingId];
        _withdraw(listing.asset, recipient, amount);
        emit BatchFundsClaimed(listingId, msg.sender, recipient, amount);
    }

    /// @notice The payee claims all remaining unsold deposits after closing a listing.
    /// @param listingId Closed listing containing the refund.
    /// @param recipient Recipient of the refund, selected by the payee.
    function claimListingRefund(uint256 listingId, address payable recipient) external nonReentrant {
        Listing storage listing = _getListing(listingId);
        if (msg.sender != listing.payee) revert Unauthorized(msg.sender);
        uint256 amount = listing.refundClaimable;
        if (amount == 0) revert NothingToClaim();

        listing.refundClaimable = 0;
        _withdraw(listing.asset, recipient, amount);
        emit ListingRefundClaimed(listingId, msg.sender, recipient, amount);
    }

    /// @notice Returns an existing listing, including its immutable price and deposits.
    function getListing(uint256 listingId) external view returns (Listing memory) {
        return _getListing(listingId);
    }

    /// @notice Returns the purchase and its associated listing in a single call.
    function getPurchase(uint256 purchaseId) external view returns (Purchase memory purchase, Listing memory listing) {
        purchase = _getPurchase(purchaseId);
        listing = _listings[purchase.listingId];
    }

    /// @notice Returns the unclaimed deposit for the payer of one settled purchase.
    function getPurchaseClaimable(uint256 purchaseId, address participant) external view returns (uint256) {
        Purchase storage purchase = _getPurchase(purchaseId);
        if (participant != purchase.payer || !purchase.settled || purchase.payerClaimed) return 0;
        return purchase.quantity * _listings[purchase.listingId].payerDeposit;
    }

    /// @notice Returns the participant's accumulated balance if they are the listing's payee.
    function getBatchClaimable(uint256 listingId, address participant) external view returns (uint256) {
        Listing storage listing = _getListing(listingId);
        return participant == listing.payee ? _payeeClaimable[listingId] : 0;
    }

    function _getListing(uint256 listingId) private view returns (Listing storage listing) {
        listing = _listings[listingId];
        if (listing.payee == address(0)) revert UnknownListing(listingId);
    }

    function _getPurchase(uint256 purchaseId) private view returns (Purchase storage purchase) {
        purchase = _purchases[purchaseId];
        if (purchase.payer == address(0)) revert UnknownPurchase(purchaseId);
    }

    function _collect(address asset, uint256 amount) private {
        uint256 liability = totalLiability[asset] + amount;
        totalLiability[asset] = liability;
        uint256 afterBalance;
        if (asset == address(0)) {
            if (msg.value != amount) revert IncorrectNativeValue(amount, msg.value);
            afterBalance = address(this).balance;
        } else {
            if (msg.value != 0) revert IncorrectNativeValue(0, msg.value);
            IERC20 token = IERC20(asset);
            uint256 beforeBalance = token.balanceOf(address(this));
            token.safeTransferFrom(msg.sender, address(this), amount);
            afterBalance = token.balanceOf(address(this));
            if (afterBalance < beforeBalance || afterBalance - beforeBalance != amount) revert UnsupportedTransfer(asset);
        }
        if (afterBalance < liability) revert InsolventAsset(asset);
    }

    /// @dev The caller consumes the entitlement before any external call. Transfer failure rolls back that update.
    function _withdraw(address asset, address payable recipient, uint256 amount) private {
        if (recipient == address(0) || recipient == address(this)) revert InvalidRecipient(recipient);
        uint256 liability = totalLiability[asset];
        uint256 beforeBalance = asset == address(0) ? address(this).balance : IERC20(asset).balanceOf(address(this));
        if (beforeBalance < liability) revert InsolventAsset(asset);
        uint256 remainingLiability = liability - amount;
        totalLiability[asset] = remainingLiability;

        uint256 afterBalance;
        if (asset == address(0)) {
            (bool success,) = recipient.call{value: amount}("");
            if (!success) revert NativeTransferFailed(recipient);
            afterBalance = address(this).balance;
        } else {
            IERC20 token = IERC20(asset);
            uint256 recipientBefore = token.balanceOf(recipient);
            token.safeTransfer(recipient, amount);
            afterBalance = token.balanceOf(address(this));
            uint256 recipientAfter = token.balanceOf(recipient);
            if (afterBalance > beforeBalance || beforeBalance - afterBalance != amount ||
                recipientAfter < recipientBefore || recipientAfter - recipientBefore != amount) {
                revert UnsupportedTransfer(asset);
            }
        }
        if (afterBalance < remainingLiability) revert InsolventAsset(asset);
    }
}
