// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * Post-quantum smart account (X Layer model).
 * Outer transactions are ordinary secp256k1. Authorization is an ML-DSA-65 or
 * SLH-DSA-SHA2-128s signature verified by the native precompiles.
 *
 * scheme 1 = ML-DSA-65  precompile 0x786C617965720000000000000000000000000100
 *           input pk(1952) || sig(3309) || msg
 * scheme 2 = SLH-DSA-SHA2-128s precompile 0x786C617965720000000000000000000000000101
 *           input pk(32) || msg(32) || sig(7856)
 */
contract PqAccount {
    address constant ML_DSA_PRECOMPILE = 0x786C617965720000000000000000000000000100;
    address constant SLH_DSA_PRECOMPILE = 0x786C617965720000000000000000000000000101;

    uint8 public immutable scheme;
    bytes public publicKey;
    uint256 public nonce;

    event Executed(address indexed to, uint256 value, bytes data);
    event Received(address indexed from, uint256 value);

    error InvalidScheme();
    error BadSignature();
    error CallFailed(bytes reason);
    error InvalidPublicKeyLength();

    constructor(uint8 scheme_, bytes memory publicKey_) {
        if (scheme_ != 1 && scheme_ != 2) revert InvalidScheme();
        if (scheme_ == 1 && publicKey_.length != 1952) revert InvalidPublicKeyLength();
        if (scheme_ == 2 && publicKey_.length != 32) revert InvalidPublicKeyLength();
        scheme = scheme_;
        publicKey = publicKey_;
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    function getUserOpHash(address to, uint256 value, bytes calldata data) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), nonce, to, value, keccak256(data), block.chainid));
    }

    function execute(address to, uint256 value, bytes calldata data, bytes calldata signature) external {
        bytes32 hash = getUserOpHash(to, value, data);
        if (!_verify(hash, signature)) revert BadSignature();
        unchecked {
            nonce += 1;
        }
        (bool ok, bytes memory reason) = to.call{value: value}(data);
        if (!ok) revert CallFailed(reason);
        emit Executed(to, value, data);
    }

    function _verify(bytes32 hash, bytes calldata signature) internal view returns (bool) {
        bytes memory pk = publicKey;
        if (scheme == 1) {
            if (signature.length != 3309) return false;
            bytes memory input = abi.encodePacked(pk, signature, hash);
            (bool ok, bytes memory ret) = ML_DSA_PRECOMPILE.staticcall(input);
            return ok && ret.length == 32 && uint8(ret[31]) == 1;
        }
        if (signature.length != 7856) return false;
        bytes memory input = abi.encodePacked(pk, hash, signature);
        (bool ok, bytes memory ret) = SLH_DSA_PRECOMPILE.staticcall(input);
        return ok && ret.length == 32 && uint8(ret[31]) == 1;
    }
}

contract PqAccountFactory {
    event AccountCreated(address indexed account, uint8 scheme, bytes32 pkHash, bytes32 salt);

    function createAccount(uint8 scheme, bytes calldata publicKey, bytes32 salt) external returns (address account) {
        account = getAddress(scheme, publicKey, salt);
        if (account.code.length > 0) return account;
        bytes memory bytecode = abi.encodePacked(type(PqAccount).creationCode, abi.encode(scheme, publicKey));
        assembly {
            account := create2(0, add(bytecode, 0x20), mload(bytecode), salt)
        }
        require(account != address(0), "create2 failed");
        emit AccountCreated(account, scheme, keccak256(publicKey), salt);
    }

    function getAddress(uint8 scheme, bytes calldata publicKey, bytes32 salt) public view returns (address) {
        bytes memory bytecode = abi.encodePacked(type(PqAccount).creationCode, abi.encode(scheme, publicKey));
        bytes32 hash = keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, keccak256(bytecode)));
        return address(uint160(uint256(hash)));
    }
}
