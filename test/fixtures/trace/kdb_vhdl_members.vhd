-- SPDX-License-Identifier: MPL-2.0
library ieee;
use ieee.std_logic_1164.all;
entity vhdl_leaf is port(mode : in std_logic); end entity;
architecture rtl of vhdl_leaf is
  type val_t is record
    payload : std_logic_vector(2 downto 0);
    flag : std_logic;
  end record;
  type rows_t is array(-2 to -1) of val_t;
  type matrix_t is array(1 downto 0, -2 to -1) of val_t;
  signal rows : rows_t;
  signal matrix : matrix_t;
begin
  rows(-1).flag <= mode;
  rows(-1).payload <= "101";
  matrix(0, -2).payload <= rows(-1).payload;
  matrix(0, -2).flag <= mode;
end rtl;
