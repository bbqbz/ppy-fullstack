// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./ERC20.sol";

/// @notice Locks native BNB on the BSC devnet. A trusted relayer releases it.
contract BnbLock {
    address public owner;
    uint256 public lockNonce;
    mapping(bytes32 => bool) public released;

    event Locked(bytes32 indexed lockId, address indexed from, uint256 amount, address ppyRecipient);
    event Released(bytes32 indexed burnId, address indexed to, uint256 amount);

    constructor(address owner_) {
        owner = owner_;
    }

    function lock(address ppyRecipient) external payable {
        require(msg.value > 0, "amount");
        require(ppyRecipient != address(0), "recipient");
        uint256 nonce = lockNonce++;
        bytes32 lockId = keccak256(abi.encode(block.chainid, nonce));
        emit Locked(lockId, msg.sender, msg.value, ppyRecipient);
    }

    function release(address to, uint256 amount, bytes32 burnId) external {
        require(msg.sender == owner, "owner");
        require(!released[burnId], "replay");
        released[burnId] = true;
        emit Released(burnId, to, amount);
        (bool ok,) = to.call{value: amount}("");
        require(ok, "pay");
    }
}

/// @notice Wrapped BNB on PPY. The relayer's ML-DSA key is the minter.
contract Bbnb is ERC20 {
    address public minter;
    uint256 public burnNonce;
    mapping(bytes32 => bool) public minted;

    event Minted(bytes32 indexed lockId, address indexed to, uint256 amount);
    event Burned(bytes32 indexed burnId, address indexed from, uint256 amount, address bscRecipient);

    constructor(address minter_) ERC20("Bridged BNB", "bBNB") {
        minter = minter_;
    }

    function mint(address to, uint256 amount, bytes32 lockId) external {
        require(msg.sender == minter, "minter");
        require(!minted[lockId], "replay");
        minted[lockId] = true;
        _mint(to, amount);
        emit Minted(lockId, to, amount);
    }

    function burn(uint256 amount, address bscRecipient) external {
        require(amount > 0, "amount");
        require(bscRecipient != address(0), "recipient");
        uint256 nonce = burnNonce++;
        bytes32 burnId = keccak256(abi.encode(block.chainid, nonce));
        _burn(msg.sender, amount);
        emit Burned(burnId, msg.sender, amount, bscRecipient);
    }
}
