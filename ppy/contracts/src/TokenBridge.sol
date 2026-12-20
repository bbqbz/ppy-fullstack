// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @notice Locks ERC-20 tokens on the BSC devnet for bridging to PPY. Owner can release locked tokens.
contract TokenLock {
    address public owner;
    uint256 public lockNonce;
    mapping(bytes32 => bool) public released;
    mapping(address => uint256) public lockedOf;

    event TokenLocked(bytes32 indexed lockId, address indexed token, address indexed from, uint256 amount, address ppyRecipient);
    event TokenReleased(bytes32 indexed burnId, address indexed token, address indexed to, uint256 amount);

    constructor(address owner_) { owner = owner_; }

    function lockToken(address token, uint256 amount, address ppyRecipient) external {
        require(amount > 0, "amount");
        require(ppyRecipient != address(0), "recipient");
        require(IERC20Min(token).transferFrom(msg.sender, address(this), amount), "transferFrom");
        lockedOf[token] += amount;
        bytes32 lockId = keccak256(abi.encode(block.chainid, address(this), lockNonce++));
        emit TokenLocked(lockId, token, msg.sender, amount, ppyRecipient);
    }

    function releaseToken(address token, address to, uint256 amount, bytes32 burnId) external {
        require(msg.sender == owner, "owner");
        require(!released[burnId], "replay");
        released[burnId] = true;
        lockedOf[token] -= amount;
        require(IERC20Min(token).transfer(to, amount), "transfer");
        emit TokenReleased(burnId, token, to, amount);
    }
}

/// @notice Test ERC-20 on the BSC devnet (demo only).
contract TestERC20 {
    string public name;
    string public symbol;
    uint8 public decimals;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 supply_) {
        name = name_;
        symbol = symbol_;
        decimals = decimals_;
        totalSupply = supply_;
        balanceOf[msg.sender] = supply_;
        emit Transfer(address(0), msg.sender, supply_);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "allowance");
            allowance[from][msg.sender] = allowed - amount;
        }
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}

/// @notice Mapped ERC-20 on PPY for one BSC devnet source token. The bridge minter mints and holders can burn to bridge back.
contract MappedToken {
    string public name;
    string public symbol;
    uint8 public decimals;
    address public immutable sourceToken;
    address public minter;
    uint256 public totalSupply;
    uint256 public burnNonce;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(bytes32 => bool) public minted;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event MappedMinted(bytes32 indexed lockId, address indexed to, uint256 amount);
    event MappedBurned(bytes32 indexed burnId, address indexed from, uint256 amount, address bscRecipient);

    constructor(string memory name_, string memory symbol_, uint8 decimals_, address sourceToken_, address minter_) {
        name = name_;
        symbol = symbol_;
        decimals = decimals_;
        sourceToken = sourceToken_;
        minter = minter_;
    }

    function mint(address to, uint256 amount, bytes32 lockId) external {
        require(msg.sender == minter, "minter");
        require(!minted[lockId], "replay");
        minted[lockId] = true;
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
        emit MappedMinted(lockId, to, amount);
    }

    function burn(uint256 amount, address bscRecipient) external {
        require(amount > 0, "amount");
        require(bscRecipient != address(0), "recipient");
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        totalSupply -= amount;
        bytes32 burnId = keccak256(abi.encode(block.chainid, address(this), burnNonce++));
        emit Transfer(msg.sender, address(0), amount);
        emit MappedBurned(burnId, msg.sender, amount, bscRecipient);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "allowance");
            allowance[from][msg.sender] = allowed - amount;
        }
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        require(balanceOf[from] >= amount, "balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
