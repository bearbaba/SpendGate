// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IERC20 (minimal)
/// @notice The subset of ERC-20 that SpendGate relies on. Declared locally so
///         the project has zero external Solidity dependencies and the full
///         audit surface fits in this repository.
interface IERC20 {
    function totalSupply() external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function decimals() external view returns (uint8);

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
}
