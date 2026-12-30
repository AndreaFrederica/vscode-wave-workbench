-- SPDX-License-Identifier: MPL-2.0
library ieee;
use ieee.std_logic_1164.all;
entity mix_leaf is
  port (clk, rst_n, sel, a, b : in std_logic;
        picked, result : out std_logic);
end entity;
architecture rtl of mix_leaf is
  signal selected, q : std_logic;
begin
  selected <= b when sel = '1' else a;
  process (clk, rst_n)
  begin
    if rst_n = '0' then
      q <= '0';
    elsif rising_edge(clk) then
      q <= selected;
    end if;
  end process;
  picked <= selected;
  result <= q;
end architecture;
