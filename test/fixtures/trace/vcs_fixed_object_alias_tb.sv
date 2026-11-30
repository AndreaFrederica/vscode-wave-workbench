// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns

package classes_pkg;
  class payload;
    logic [4:7] value;

    function new(int value);
      this.value = value;
    endfunction
  endclass
endpackage

module external_writer;
  import classes_pkg::*;
  payload other;

  initial begin
    #2;
    other = cross_tb.watched;
    #2;
    other.value = 7;
    other.value = 8;
    #2;
    other.value = 10;
    #2;
    other = null;
  end
endmodule

module cross_tb;
  import classes_pkg::*;
  payload watched;
  external_writer owner();

  initial begin
    watched = new(3);
    #3;
    watched = null;
    #2;
    watched = new(9);
    #6 $finish;
  end
endmodule
